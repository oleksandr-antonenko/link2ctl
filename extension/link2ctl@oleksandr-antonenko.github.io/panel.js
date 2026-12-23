import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import Clutter from 'gi://Clutter';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';

// Insta360 Link 2 in the GNOME top bar. All camera I/O goes through the link2ctl CLI (UVC XU ioctls).
const findTool = name => GLib.find_program_in_path(name) ??
    GLib.build_filenamev([GLib.get_home_dir(), '.local', 'bin', name]);
const CLI = findTool('link2ctl');
const PREVIEW = findTool('link2-preview');

// Language: "language" in ~/.config/link2ctl/state.json (set with `link2ctl lang ru|en|auto`),
// otherwise the session locale.
let RU = false;
function detectLanguage() {
    try {
        const path = GLib.build_filenamev([GLib.get_user_config_dir(), 'link2ctl', 'state.json']);
        const [, bytes] = GLib.file_get_contents(path);
        const lang = JSON.parse(new TextDecoder().decode(bytes)).language;
        if (lang === 'ru' || lang === 'en')
            return lang === 'ru';
    } catch {
        // no config yet
    }
    return GLib.get_language_names().some(l => l.startsWith('ru'));
}
const STRINGS = {
    preview: ['Preview', 'Предпросмотр'],
    normal: ['Normal', 'Обычный'],
    tracking: ['AI tracking', 'AI-трекинг'],
    deskview: ['DeskView', 'DeskView'],
    whiteboard: ['Whiteboard', 'Доска (Whiteboard)'],
    head: ['Head', 'Голова'],
    half: ['Half body', 'По пояс'],
    full: ['Full body', 'В полный рост'],
    framing: ['Tracking framing', 'Кадр трекинга'],
    framingIs: ['Tracking framing: %s', 'Кадр трекинга: %s'],
    exposure: ['Exposure', 'Экспозиция'],
    zoom: ['Zoom', 'Зум'],
    pan: ['Pan', 'Поворот'],
    tilt: ['Tilt', 'Наклон'],
    wbAuto: ['White balance: auto', 'Баланс белого: авто'],
    wb: ['White bal.', 'Баланс бел.'],
    savedNote: ['Settings for “%s” saved to “%s”', 'Настройки «%s» сохранены для «%s»'],
    place: ['Workplace', 'Рабочее место'],
    placeIs: ['Workplace: %s', 'Рабочее место: %s'],
    newPlace: ['New workplace', 'Новое место'],
    create: ['Create', 'Создать'],
    applyingPlace: ['workplace “%s”…', 'место «%s»…'],
    switching: ['switching…', 'переключаю…'],
    save: ['Save “%s” for “%s”', 'Сохранить «%s» для «%s»'],
    overwrite: ['Overwrite “%s” for “%s”', 'Перезаписать «%s» для «%s»'],
    reset: ['Reset “%s” for “%s”', 'Сбросить «%s» для «%s»'],
};
function _(key, ...args) {
    let text = STRINGS[key][RU ? 1 : 0];
    for (const a of args)
        text = text.replace('%s', a);
    return text;
}

let MODES = [], FRAMING = [];
const STEP = 1; // degrees per arrow press (camera resolution is 1°)

let indicator = null, monitor = null, monitorId = 0, presenceTimer = 0;

function run(args) {
    return new Promise(resolve => {
        try {
            const p = Gio.Subprocess.new([CLI, ...args],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
            p.communicate_utf8_async(null, null, (proc, res) => {
                try {
                    const [, out, err] = proc.communicate_utf8_finish(res);
                    if (!proc.get_successful())
                        console.warn(`link2: ${args.join(' ')}: ${err}`);
                    resolve(out);
                } catch (e) {
                    logError(e, 'link2');
                    resolve(null);
                }
            });
        } catch (e) {
            logError(e, 'link2');
            resolve(null);
        }
    });
}

class SliderRow {
    constructor(menu, title, onChange, nudge = 0) {
        this.item = new PopupMenu.PopupBaseMenuItem({activate: false});
        this.label = new St.Label({text: title, y_align: Clutter.ActorAlign.CENTER, style: 'min-width: 6.5em;'});
        this.slider = new Slider(0);
        this.slider.x_expand = true;
        // Value field: shows the current value, type a number and press Enter to set it
        this.value = new St.Entry({
            y_align: Clutter.ActorAlign.CENTER, can_focus: true,
            style: 'width: 3.6em; min-height: 0; padding: 2px 4px; margin-left: 4px; text-align: right;',
        });
        this.value.clutter_text.connect('activate', () => this._typed());
        this.value.clutter_text.connect('key-focus-out', () => this._typed());
        const arrow = (icon, delta) => {
            const b = new St.Button({
                can_focus: true, y_align: Clutter.ActorAlign.CENTER,
                style: 'padding: 2px; margin: 0 2px; border-radius: 4px;',
                child: new St.Icon({icon_name: icon, icon_size: 12}),
            });
            b.connect('clicked', () => this.nudge(delta));
            return b;
        };
        this.item.add_child(this.label);
        if (nudge)
            this.item.add_child(arrow('go-previous-symbolic', -nudge));
        this.item.add_child(this.slider);
        if (nudge)
            this.item.add_child(arrow('go-next-symbolic', nudge));
        this.item.add_child(this.value);
        menu.addMenuItem(this.item);
        this.range = null;
        this._timer = 0;
        this._quiet = false;
        this.slider.connect('notify::value', () => {
            if (this._quiet || !this.range)
                return;
            this._show();
            if (this._timer)
                GLib.source_remove(this._timer);
            this._timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 150, () => {
                this._timer = 0;
                onChange(this.get());
                return GLib.SOURCE_REMOVE;
            });
        });
    }

    nudge(delta) {
        if (!this.range)
            return;
        const {min, max} = this.range;
        const v = Math.min(max, Math.max(min, this.get() + delta));
        this.slider.value = (v - min) / (max - min); // goes through the debounced onChange
    }

    get() {
        const {min, max, step} = this.range;
        const raw = min + this.slider.value * (max - min);
        return Math.round(raw / step) * step;
    }

    set(range) {
        this.range = range;
        this._quiet = true;
        this.slider.value = (range.value - range.min) / (range.max - range.min);
        this._quiet = false;
        this._show();
    }

    _typed() {
        if (!this.range)
            return;
        const n = parseFloat(this.value.text.replace(',', '.').replace(/[^0-9.+-]/g, ''));
        if (Number.isFinite(n)) {
            const {min, max} = this.range;
            const v = Math.min(max, Math.max(min, this.parse ? this.parse(n) : n));
            if (Math.abs(v - this.get()) >= this.range.step / 2)
                this.slider.value = (v - min) / (max - min); // goes through the debounced onChange
        }
        this._show(true);
    }

    _show(force = false) {
        if (!force && this.value.clutter_text.has_key_focus())
            return; // do not overwrite what the user is typing
        this.value.text = this.format ? this.format(this.get()) : String(this.get());
    }

    destroy() {
        if (this._timer)
            GLib.source_remove(this._timer);
    }
}

class Indicator {
    constructor() {
        this.button = new PanelMenu.Button(0.5, 'Insta360 Link 2');
        this.button.add_child(new St.Icon({icon_name: 'camera-web-symbolic', style_class: 'system-status-icon'}));
        const menu = this.button.menu;
        this.state = null;
        this.busy = false;

        this.title = new PopupMenu.PopupMenuItem('Insta360 Link 2', {reactive: false});
        menu.addMenuItem(this.title);

        this.preview = null;
        this.previewItem = new PopupMenu.PopupSwitchMenuItem(_('preview'), false);
        this.previewItem.connect('toggled', (_i, on) => this._preview(on));
        menu.addMenuItem(this.previewItem);
        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        this.modeItems = {};
        for (const [id, label] of MODES) {
            const item = new PopupMenu.PopupMenuItem(label);
            item.connect('activate', () => this._mode(id));
            menu.addMenuItem(item);
            this.modeItems[id] = item;
        }

        this.framing = new PopupMenu.PopupSubMenuMenuItem(_('framing'));
        this.framingItems = {};
        for (const [id, label] of FRAMING) {
            const item = new PopupMenu.PopupMenuItem(label);
            item.connect('activate', async () => {
                await run(['framing', id]);
                this.refresh();
            });
            this.framing.menu.addMenuItem(item);
            this.framingItems[id] = item;
        }
        menu.addMenuItem(this.framing);

        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this.exposure = new SliderRow(menu, _('exposure'), v => run(['set', `brightness=${v}`]), 2);
        this.zoom = new SliderRow(menu, _('zoom'), v => run(['set', `zoom=${v}`]), 10);
        this.zoom.format = v => `${(v / 100).toFixed(1)}×`;
        this.zoom.parse = n => (n <= 4 ? n * 100 : n); // 1.5 or 150
        this.pan = new SliderRow(menu, _('pan'), v => run(['set', `pan=${v / 3600}`]));
        this.pan.format = v => `${Math.round(v / 3600)}°`;
        this.pan.parse = n => n * 3600;
        this.tilt = new SliderRow(menu, _('tilt'), v => run(['set', `tilt=${v / 3600}`]));
        this.tilt.format = v => `${Math.round(v / 3600)}°`;
        this.tilt.parse = n => n * 3600;
        this.wbAuto = new PopupMenu.PopupSwitchMenuItem(_('wbAuto'), true);
        this.wbAuto.connect('toggled', async (_i, on) => {
            await run(['set', `wb=${on ? 'auto' : this.wb.get()}`]);
            this.refresh();
        });
        menu.addMenuItem(this.wbAuto);
        this.wb = new SliderRow(menu, _('wb'), async v => {
            await run(['set', `wb=${v}`]); // a manual temperature turns auto off
            this.refresh();
        }, 100);
        this.wb.format = v => `${v}K`;
        this.sliders = [this.exposure, this.zoom, this.pan, this.tilt, this.wb];

        const pad = new PopupMenu.PopupBaseMenuItem({activate: false});
        const box = new St.BoxLayout({x_expand: true, x_align: Clutter.ActorAlign.CENTER, style: 'spacing: 6px;'});
        const btn = (icon, cb) => {
            const b = new St.Button({
                style_class: 'icon-button', can_focus: true,
                child: new St.Icon({icon_name: icon, icon_size: 16}),
            });
            b.connect('clicked', cb);
            box.add_child(b);
        };
        btn('go-previous-symbolic', () => this._move(-STEP, 0));
        btn('go-up-symbolic', () => this._move(0, STEP));
        btn('go-down-symbolic', () => this._move(0, -STEP));
        btn('go-next-symbolic', () => this._move(STEP, 0));
        btn('view-restore-symbolic', async () => {
            await run(['center']);
            this.refresh();
        });
        pad.add_child(box);
        menu.addMenuItem(pad);

        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this.remember = new PopupMenu.PopupMenuItem('');
        this.remember.connect('activate', async () => {
            await run(['remember']);
            Main.notify('Insta360 Link 2', _('savedNote', this._modeLabel(), this.state?.place));
            this.refresh();
        });
        menu.addMenuItem(this.remember);
        this.forget = new PopupMenu.PopupMenuItem('');
        this.forget.connect('activate', async () => {
            await run(['forget']);
            this.refresh();
        });
        menu.addMenuItem(this.forget);

        // Workplaces: each keeps its own settings per mode (position, zoom, exposure, white balance, framing)
        this.places = new PopupMenu.PopupSubMenuMenuItem(_('place'));
        menu.addMenuItem(this.places, 2);
        this.placeSection = new PopupMenu.PopupMenuSection();
        this.places.menu.addMenuItem(this.placeSection);
        const newRow = new PopupMenu.PopupBaseMenuItem({activate: false});
        this.placeName = new St.Entry({
            hint_text: _('newPlace'), can_focus: true, x_expand: true,
            style: 'min-height: 0; padding: 3px 6px;',
        });
        const create = async () => {
            await run(['place', 'new', this.placeName.text.trim()]);
            this.placeName.text = '';
            this.refresh();
        };
        this.placeName.clutter_text.connect('activate', create);
        const createBtn = new St.Button({
            label: _('create'), can_focus: true, y_align: Clutter.ActorAlign.CENTER,
            style: 'padding: 3px 8px; margin-left: 6px; border-radius: 6px; background-color: rgba(255,255,255,0.1);',
        });
        createBtn.connect('clicked', create);
        newRow.add_child(this.placeName);
        newRow.add_child(createBtn);
        this.places.menu.addMenuItem(newRow);

        menu.connect('open-state-changed', (_m, open) => {
            if (open)
                this.refresh();
        });
        Main.panel.addToStatusArea('link2-camera', this.button);
        this.button.hide();
    }

    _preview(on) {
        if (!on) {
            this.preview?.send_signal(15);
            return;
        }
        if (this.preview)
            return;
        try {
            const p = Gio.Subprocess.new([PREVIEW], Gio.SubprocessFlags.NONE);
            this.preview = p;
            p.wait_async(null, () => {
                if (this.preview === p)
                    this.preview = null;
                this.previewItem?.setToggleState(false);
            });
        } catch (e) {
            logError(e, 'link2 preview');
            this.previewItem.setToggleState(false);
        }
    }

    _fillPlaces(names, active) {
        this.placeSection.removeAll();
        for (const name of names) {
            const item = new PopupMenu.PopupMenuItem(name);
            item.setOrnament(name === active ? PopupMenu.Ornament.DOT : PopupMenu.Ornament.NO_DOT);
            item.connect('activate', async () => {
                this.busy = true;
                this.title.label.text = `Insta360 Link 2 — ${_('applyingPlace', name)}`;
                await run(['place', 'use', name]);
                this.busy = false;
                this.refresh();
            });
            if (names.length > 1) {
                const del = new St.Button({
                    can_focus: true, x_expand: true, x_align: Clutter.ActorAlign.END,
                    style: 'padding: 2px; border-radius: 4px;',
                    child: new St.Icon({icon_name: 'window-close-symbolic', icon_size: 12}),
                });
                del.connect('clicked', async () => {
                    await run(['place', 'delete', name]);
                    this.refresh();
                });
                item.add_child(del);
            }
            this.placeSection.addMenuItem(item);
        }
        this.places.label.text = _('placeIs', active);
    }

    _modeLabel() {
        return MODES.find(([id]) => id === this.state?.mode)?.[1] ?? this.state?.mode ?? '';
    }

    async _mode(id) {
        this.busy = true;
        this.title.label.text = `Insta360 Link 2 — ${_('switching')}`;
        await run(['mode', id]);
        this.busy = false;
        this.refresh();
    }

    async _move(dx, dy) {
        await run(['move', String(dx), String(dy)]);
        this.refresh();
    }

    async refresh() {
        const out = await run(['state']);
        let s = null;
        try {
            s = out ? JSON.parse(out) : null;
        } catch (e) {
            logError(e, 'link2');
        }
        if (!this.button)
            return;
        this.state = s;
        this.button.visible = Boolean(s?.present);
        if (!s?.present)
            return;
        if (!this.busy)
            this.title.label.text = 'Insta360 Link 2';
        for (const [id, item] of Object.entries(this.modeItems))
            item.setOrnament(id === s.mode ? PopupMenu.Ornament.DOT : PopupMenu.Ornament.NO_DOT);
        for (const [id, item] of Object.entries(this.framingItems))
            item.setOrnament(id === s.framing ? PopupMenu.Ornament.DOT : PopupMenu.Ornament.NO_DOT);
        this.framing.label.text = _('framingIs', FRAMING.find(([id]) => id === s.framing)?.[1] ?? '');
        this.framing.visible = s.mode === 'tracking';
        const c = s.controls;
        this.exposure.set(c.brightness);
        this.zoom.set(c.zoom_absolute);
        this.pan.set(c.pan_absolute);
        this.tilt.set(c.tilt_absolute);
        if (c.white_balance_temperature)
            this.wb.set(c.white_balance_temperature);
        this.wbAuto.setToggleState(s.wb_auto);
        this.wb.item.reactive = true;
        this.wb.item.opacity = s.wb_auto ? 128 : 255;
        const key = JSON.stringify([s.places, s.place]);
        if (key !== this._placeKey) {
            this._placeKey = key;
            this._fillPlaces(s.places, s.place);
        }
        const label = this._modeLabel();
        const saved = s.saved_modes.includes(s.mode);
        this.remember.label.text = _(saved ? 'overwrite' : 'save', label, s.place);
        this.forget.label.text = _('reset', label, s.place);
        // mark modes that have saved settings in this workplace
        for (const [id, text] of MODES)
            this.modeItems[id].label.text = s.saved_modes.includes(id) ? `${text}  ✓` : text;
        this.forget.visible = saved;
    }

    destroy() {
        this.preview?.send_signal(15);
        this.previewItem = null;
        this.sliders.forEach(s => s.destroy());
        this.button.destroy();
        this.button = null;
    }
}

export function enable() {
    RU = detectLanguage();
    MODES = ['normal', 'tracking', 'deskview', 'whiteboard'].map(id => [id, _(id)]);
    FRAMING = ['head', 'half', 'full'].map(id => [id, _(id)]);
    indicator = new Indicator();
    indicator.refresh();
    // Camera plugged in or out: /dev/video* nodes appear or disappear
    monitor = Gio.File.new_for_path('/dev').monitor_directory(Gio.FileMonitorFlags.NONE, null);
    monitorId = monitor.connect('changed', (_m, file) => {
        if (!file.get_basename().startsWith('video'))
            return;
        if (presenceTimer)
            GLib.source_remove(presenceTimer);
        presenceTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1500, () => {
            presenceTimer = 0;
            indicator?.refresh();
            return GLib.SOURCE_REMOVE;
        });
    });
}

export function disable() {
    if (presenceTimer)
        GLib.source_remove(presenceTimer);
    presenceTimer = 0;
    if (monitor) {
        monitor.disconnect(monitorId);
        monitor.cancel();
    }
    monitor = null;
    indicator?.destroy();
    indicator = null;
}
