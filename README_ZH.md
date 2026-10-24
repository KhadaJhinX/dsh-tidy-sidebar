# dsh-tidy-sidebar · 侧栏收纳

一个 DSH 插件，把左侧栏那一列交给你自己：**拖动行调整顺序**、**把不常用的行收进「更多」**、**桌面端和手机端共用同一套顺序**。

## 功能

- **拖动排序**：抓住「插件 / Purge / 记忆系统 / …」拖到另一行上方或下方，会有一条 2px 的横线指示落点。
- **更多收纳**：把某一行拖到「更多」上，它就进入收纳桶，列里只剩一个「更多」；点「更多」就地展开（文字变成「收起」），再点收起。把桶里的行拖回普通行即可取出。
- **新收进来的排在最上面**，刚收起来的东西展开就是第一个。
- **跨端一套顺序**：顺序存在宿主（`$DSH_HOME/tidy-sidebar/panel-prefs.json`），不放在页面存储里。电脑上拖完，通过 dsh-pocket（局域网或公网隧道）连着的手机马上跟着变，反过来也一样，**不用刷新页面**。
- **手机可拖动**：长按约 0.3 秒进入拖动；快速滑动仍然是滚动列表。
- **空闲不耗电**：每个打开的页面只挂一条挂起请求，宿主真的改了才回应，没有轮询循环。

## 安装

```bash
dsh plugin --profile desktop add git+https://gitee.com/KhadaJhinX/dsh-tidy-sidebar.git
```

或者从本地目录装：

```bash
dsh plugin --profile desktop add file:/path/to/dsh-tidy-sidebar
```

把 `desktop` 换成你实际启动的 profile（`web`、`tui` …）即可。

装完**重启 DSH** —— 插件的宿主半边只在启动时加载（浏览器半边才会热更新）。从 0.1.5 起，之后通过插件市场**更新**就不必再重启了：市场仍会提示「需重启」（它按宿主半边判断，插件改不了那行字），但宿主半边盯着磁盘上的 `lib/client.js`，一换版本就让所有打开的页面自动刷新一次，那行提示可以忽略。（更新到 0.1.5 这一次本身仍需重启，因为负责盯着文件的那半正好在这次被换掉。）

## 更新

在非 GitHub 主机上用 `git+https://` 安装时，插件市场比的是 profile 锁文件里记录的**提交**与远端 `HEAD`，所以往 `master` 推任何一次都会显示为可更新（它缓存 30 分钟）。真正触发更新的是提交差异，不是版本号——但版本号该改还是改，发布记录才读得懂，registry 与 GitHub 安装也比它，所以一条命令做完整套：

```bash
npm run release          # 0.1.1 -> 0.1.2：改版本、跑测试、提交、打 tag、推送
npm run release -- 0.2.0 # 指定版本号
```

## 卸载

```bash
dsh plugin --profile desktop remove dsh-tidy-sidebar
```

自带侧栏全程都在运行——本插件只是给它加装饰——所以卸载后就是干净的原始侧栏，没有需要修复的东西。

在插件市场里**停用**也一样：宿主半边的路由一消失，装饰层几秒内自己撤掉（清掉行上的 `order`、`display`、拖拽属性和注入的样式表），不用重启、也不用刷新页面。如果停用后侧栏没变，说明停用没有真正落盘，去「插件市场 → 已安装」重新点一次，或看 `.dsh-market/state.json` 的 `disabled` 里有没有它。

## 兼容性

本插件不自己构建侧栏，而是找到自带侧栏已经渲染的那一列，就地加装饰。行的识别靠 css-module 类名里稳定的后半段（`panelList`、`panelRow`、`panelTitle`、`panelGlyph`），排序用 flex `order`、收起用 `display: none`，所以既不动 DOM 节点，也不用让 React 知道。万一某个 DSH 版本把这些类名改了，装饰会直接不生效，你得到的就是普通侧栏——不会坏，也不用卸载。

## 结构

| 部分 | 文件 | 作用 |
| --- | --- | --- |
| 宿主半边 | `lib/index.js` | `/tidy-sidebar` 下两条路由：`prefs`（读写顺序）、`watch`（挂起请求，顺序变化时回应）。写入走临时文件 + `rename`，不会读到写了一半的文件。 |
| 浏览器半边 | `lib/client.js` | 装饰层：给每行打上面板 id、套用顺序、画出「更多」行，并负责拖动、触屏与同步。 |
| patch 层 | `cordis.patch.yml` | 纯 `insert` 本包。自带的 `ui-sidebar` 保持启用，这样别的插件（比如插件市场）的侧栏行才不会随着本 bundle 重载而消失。 |

顺序的格式是 `{"order": [...ids], "folded": [...ids], "open": false}` —— 行顺序、收进「更多」的行、桶是否展开。不认识的 id 会被忽略，所以卸载某个插件后它自动从顺序里消失。

## 存储

`$DSH_HOME/tidy-sidebar/panel-prefs.json`（默认 `~/.dsh/tidy-sidebar/panel-prefs.json`）。删掉它即恢复官方顺序。

## 许可

MIT。内置侧栏取自 DSH `@deepseek-ai/dsh-client-ui-sidebar`（MIT，版权归 DeepSeek）。
