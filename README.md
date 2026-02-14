# AI 聊天导航（ChatGPT / Gemini）

为 ChatGPT 和 Gemini 页面提供悬浮目录导航，方便在长对话中快速定位问题和回答。

## 功能

- 支持站点：`chatgpt.com`、`chat.openai.com`、`gemini.google.com`
- 自动提取并索引聊天内容，点击目录项可跳转到对应消息
- 支持「提问 / 回答」视角切换
- 支持搜索、排序（从旧到新 / 从新到旧）
- 支持一键跳到最新消息、导出当前视角目录为 `.txt`
- 适配 SPA 路由切换，聊天页面变化后自动刷新索引

## 安装（Chrome / Edge）

1. 下载或克隆本仓库。
2. 打开扩展管理页：
   - Chrome: `chrome://extensions/`
   - Edge: `edge://extensions/`
3. 打开「开发者模式」。
4. 选择「加载已解压的扩展程序」，选择本项目目录。

## 使用

- 打开 ChatGPT 或 Gemini 聊天页面后，右侧会出现可折叠悬浮导航。
- 拖动圆形按钮可调整导航位置。
- 通过顶部按钮切换视角、排序、跳到最新、导出目录。
- 在搜索框中输入关键词可快速过滤目录项。

## 项目文件

- `manifest.json`：扩展配置（Manifest V3）
- `content.js`：目录索引、跳转与交互逻辑
- `styles.css`：悬浮导航样式
