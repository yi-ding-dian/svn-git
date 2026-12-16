/* Chromium < 98（例如 Deepin 自带浏览器 / Chromium 93）没有 structuredClone：
 * pdf.js v4 处理部分图片数据时会调用它，缺失会让页面渲染卡住或 drawImage 报错。
 * 这个文件由 scripts/build-web.mjs 拼到 dist/client/pdf.worker.min.mjs 文件头（worker 侧兜底）；
 * 主线程的同一份兜底写在 src/client/filesystem/views/preview/office/pdf-view.tsx 里。 */
if (typeof globalThis.structuredClone !== 'function') {
  var __svngitStructuredClone = function (v, seen) {
    if (v === null || typeof v !== 'object') return v;
    if (seen.has(v)) return seen.get(v);
    if (v instanceof ArrayBuffer) return v.slice(0);
    if (ArrayBuffer.isView(v)) {
      if (v instanceof DataView) return new DataView(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength));
      return new v.constructor(v);
    }
    if (v instanceof Date) return new Date(v.getTime());
    if (v instanceof RegExp) return new RegExp(v.source, v.flags);
    if (v instanceof Map) {
      var m = new Map();
      seen.set(v, m);
      v.forEach(function (val, k) { m.set(__svngitStructuredClone(k, seen), __svngitStructuredClone(val, seen)); });
      return m;
    }
    if (v instanceof Set) {
      var s = new Set();
      seen.set(v, s);
      v.forEach(function (val) { s.add(__svngitStructuredClone(val, seen)); });
      return s;
    }
    if (Array.isArray(v)) {
      var a = [];
      seen.set(v, a);
      for (var i = 0; i < v.length; i++) a.push(__svngitStructuredClone(v[i], seen));
      return a;
    }
    // 原生宿主对象（ImageBitmap/ImageData/Blob/OffscreenCanvas/FontFace 等）不可递归克隆：保留引用
    var proto = Object.getPrototypeOf(v);
    if (proto !== Object.prototype && proto !== null) return v;
    var o = {};
    seen.set(v, o);
    var keys = Object.keys(v);
    for (var j = 0; j < keys.length; j++) o[keys[j]] = __svngitStructuredClone(v[keys[j]], seen);
    return o;
  };
  globalThis.structuredClone = function (v) {
    return __svngitStructuredClone(v, new WeakMap());
  };
}
