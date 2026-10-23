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

装完**重启 DSH** —— 插件的宿主半边只在启动时加载（浏览器半边才会热更新）。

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

自带侧栏会自动恢复：这个包的 patch 层随包一起消失。

## 兼容性

插件里的侧栏是 DSH `0.2.1-rc.2` 那一版，只加了收纳与同步逻辑，其余原样。如果某个 DSH 版本改了侧栏内部的 slot / props 契约，可能需要对应更新本插件；万一更新后这一列显示异常，卸载插件即可回到自带侧栏。

## 结构

| 部分 | 文件 | 作用 |
| --- | --- | --- |
| 宿主半边 | `lib/index.js` | `/tidy-sidebar` 下两条路由：`prefs`（读写顺序）、`watch`（挂起请求，顺序变化时回应）。写入走临时文件 + `rename`，不会读到写了一半的文件。 |
| 浏览器半边 | `lib/client.js` | 侧栏本体：与自带侧栏同样的结构，另加拖动、更多桶与同步循环。 |
| patch 层 | `cordis.patch.yml` | 关掉自带的 `ui-sidebar`，挂上本插件。 |

顺序的格式是 `{"order": [...ids], "folded": [...ids], "open": false}` —— 行顺序、收进「更多」的行、桶是否展开。不认识的 id 会被忽略，所以卸载某个插件后它自动从顺序里消失。

## 存储

`$DSH_HOME/tidy-sidebar/panel-prefs.json`（默认 `~/.dsh/tidy-sidebar/panel-prefs.json`）。该文件不存在时，会先读一次打包前补丁留下的 `$DSH_HOME/sidebar-nav/panel-prefs.json`，升级不会丢顺序。

## 许可

MIT。内置侧栏取自 DSH `@deepseek-ai/dsh-client-ui-sidebar`（MIT，版权归 DeepSeek）。
