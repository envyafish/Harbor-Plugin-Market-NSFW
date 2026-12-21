# Harbor 插件市场 · NSFW

Harbor 的 NSFW 插件仓库。这里只收录仅限成年人浏览的插件，与主市场分开。

插件能用的接口见 [docs/PLUGIN_HOST.md](docs/PLUGIN_HOST.md)。

## 目录

```text
catalog.json
plugins/<id>/
  manifest.json
  index.js
```

`path` 指向插件文件夹。`id`、`name`、`version`、`author`、`description` 必须和这个文件夹里的 `manifest.json` 一致。`author` 必填。`version` 是三段数字，例如 `1.0.0`。

## 在 Harbor 中使用

把本仓库放到 GitHub 后，在「插件」→「管理市场」里填写仓库地址，或 `owner/repo`。Harbor 会读取根目录的 `catalog.json`，先看 `main`，再看 `master`。

## 提交插件

1. 把插件放进 `plugins/<id>/`。文件夹名要等于清单里的 `id`。
2. 在 `catalog.json` 的 `plugins` 里加一条。
3. 发 Pull Request。

更新已有插件时同时升高 `manifest.json` 和 `catalog.json` 里的 `version`。

## 现有插件

- **51吃瓜** `1.0.1`：浏览 51吃瓜网的内容和视频，支持搜索、翻页和详情，图片会先解密再显示。首页有最新吃瓜、热门大瓜、吃瓜榜单三行，列表顶部可以切换主站、永久地址和官方入口。内容来自第三方站点，仅限成年人浏览。
