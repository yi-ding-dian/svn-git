/** detectHtmlPreviewIssue 单测：区分「普通静态 HTML 可预览」与「依赖构建/开发服务器入口、站内预览必白屏」。
 *
 *  背景：浏览模式用 sandbox iframe 加载 /api/raw/<tab>/<rel> 预览 HTML。
 *  工程入口 HTML（Vite 风格 `<script type="module" src="/src/work/main.tsx">`）在 iframe 里
 *  加载不到入口模块，页面只剩空的 #root → 全白，用户不知道发生了什么。
 *  这里把判定口径钉死：命中入口依赖才提示，普通静态页不能误报。
 */
import { detectHtmlPreviewIssue } from '../dist/shared/html-preview.js';

let fail = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? '✅' : '❌'} ${name}${detail ? ' | ' + detail : ''}`);
  if (!cond) fail++;
};
const issue = (html) => detectHtmlPreviewIssue(html);

// ============ 必须判定为不可预览（真实工程入口形态） ============
const workHtml = `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <title>工作台</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/work/main.tsx"></script>
  </body>
</html>`;
const iWork = issue(workHtml);
check('Vite 入口（/src/work/main.tsx）判定不可预览', iWork !== null, JSON.stringify(iWork));
check('详情指向出问题的模块', !!iWork && String(iWork.detail).includes('/src/work/main.tsx'), iWork?.detail);

const iVitePreamble = issue(`<script type="module">import { injectIntoGlobalHook } from "/@react-refresh"; injectIntoGlobalHook(window);</script>`);
check('Vite 内联 preamble（/@react-refresh）判定不可预览', iVitePreamble !== null);

const iVite = issue('<script type="module" src="/@vite/client"></script><div id="root"></div>');
check('/@vite/client 判定不可预览', iVite !== null);

const iTs = issue(`<div id="root"></div><script type="module" src="./main.ts"></script>`);
check('相对路径 .ts 入口判定不可预览', iTs !== null && iTs.detail === './main.ts');

const iTsx = issue(`<script src="app.tsx"></script>`);
check('普通 script 指向 .tsx 源码判定不可预览', iTsx !== null && iTsx.detail === 'app.tsx');

const iInlineRoot = issue(`<script type="module">import { boot } from '/src/boot.ts'; boot();</script>`);
check('内联 module 根路径 import 判定不可预览', iInlineRoot !== null && iInlineRoot.kind === 'root-relative-import');

const iInlineTsx = issue(`<script type="module">import App from './App.tsx'; render(App);</script>`);
check('内联 module 指向 .tsx 判定不可预览', iInlineTsx !== null);

const iBare = issue(`<script type="module">import React from 'react'; import { createRoot } from 'react-dom/client'; createRoot(document.body).render(React.createElement('div'));</script>`);
check('内联 module 裸模块名（react）判定不可预览', iBare !== null && iBare.kind === 'bare-import');

const iDynamic = issue(`<script type="module">import('/src/main.jsx');</script>`);
check('动态 import 根路径 .jsx 判定不可预览', iDynamic !== null);

// ============ 必须保持可预览（普通静态 HTML，不能误报） ============
const staticHtml = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>Static Page</title>
    <link rel="stylesheet" href="./style.css" />
  </head>
  <body>
    <h1>Hello</h1>
    <img src="img/logo.png" alt="logo" />
    <script src="./app.js"></script>
    <script>
      document.querySelector('h1').textContent = 'Hello static';
    </script>
  </body>
</html>`;
check('普通静态 HTML（相对 CSS/JS/图片）保持可预览', issue(staticHtml) === null, String(JSON.stringify(issue(staticHtml))));

check(
  '相对路径的静态 module 脚本保持可预览',
  issue('<script type="module" src="./main.js"></script><div id="app"></div>') === null,
);

check(
  '相对路径的内联 module import 保持可预览',
  issue(`<script type="module">import { init } from './init.js'; init();</script>`) === null,
);

check(
  '外链 CDN 脚本保持可预览',
  issue('<script src="https://cdn.example.com/lib.js"></script><script type="module" src="https://cdn.example.com/m.js"></script>') === null,
);

check(
  '注释掉的 Vite 入口不算问题',
  issue('<!-- <script type="module" src="/src/main.tsx"></script> --><h1>ok</h1>') === null,
);

check(
  '根路径 CSS / 图片不影响（不误判为不可预览）',
  issue('<link rel="stylesheet" href="/assets/site.css"><img src="/assets/a.png"><h1>ok</h1>') === null,
);

check(
  '有 importmap 时裸模块名不误报',
  issue('<script type="importmap">{"imports":{"vue":"./vue.js"}}</script><script type="module">import { createApp } from "vue"; createApp();</script>') === null,
);

check(
  '/api/raw/ 前缀的根路径 module 脚本视为可预览',
  issue('<script type="module" src="/api/raw/tab-1/demo/main.js"></script>') === null,
);

check('空内容返回 null', issue('') === null && issue('<html><body></body></html>') === null);

if (fail) {
  console.error(`\n${fail} 项失败`);
  process.exit(1);
}
console.log('\n全部通过');
