import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Panel from './panel.js';

export default class Link2CtlExtension extends Extension {
    enable() {
        Panel.enable();
    }

    disable() {
        Panel.disable();
    }
}
