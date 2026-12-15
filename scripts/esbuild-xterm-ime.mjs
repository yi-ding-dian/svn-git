/** esbuild 插件：给 @xterm/xterm 6.0.0 注入 IME 中文输入修复（上游 PR #5614，尚未发到 npm 正式版）。
 *
 *  6.0.0 的 CoreBrowserTerminal._inputEvent 用 `(!ev.composed || !_keyDownSeen)` 过滤
 *  insertText 事件——中文输入法确认候选词/标点时浏览器派发的 insertText 常是
 *  composed=true 且 keydown 尚未 keyup，事件被静默丢弃（表现为「SSH 终端无法输入中文」）。
 *  修复（与上游一致）：改用 CompositionHelper 的 isComposing / isSendingComposition 判断，
 *  非组合期、非发送期的 insertText 一律接受；组合期间仍由 CompositionHelper 统一发送，不重复。
 *
 *  只在构建时对打包内容做字符串替换（**不改 node_modules 里的文件**）：
 *  npm ci 后直接构建就带修复；xterm 升级到已修复版本后目标串对不上则原样放行。 */
import fs from 'node:fs';

/** 两个构建产物（xterm.mjs / xterm.js）里这两段的写法一致 */
const GATE_OLD = '(!e.composed||!this._keyDownSeen)&&!this.optionsService.rawOptions.screenReaderMode';
const GATE_NEW =
  '!this._compositionHelper.isComposing&&!this._compositionHelper.isSendingComposition&&!this.optionsService.rawOptions.screenReaderMode';
const GETTER_OLD = 'get isComposing(){return this._isComposing}';
const GETTER_NEW =
  'get isComposing(){return this._isComposing}get isSendingComposition(){return this._isSendingComposition}';

export function xtermImePatchPlugin() {
  return {
    name: 'xterm-ime-patch',
    setup(build) {
      build.onLoad({ filter: /[\\/]@xterm[\\/]xterm[\\/]lib[\\/]xterm\.(mjs|js)$/ }, (args) => {
        let contents = fs.readFileSync(args.path, 'utf8');
        if (contents.includes(GATE_OLD) && contents.includes(GETTER_OLD)) {
          contents = contents.replace(GATE_OLD, GATE_NEW).replace(GETTER_OLD, GETTER_NEW);
        }
        return { contents, loader: 'js' };
      });
    },
  };
}
