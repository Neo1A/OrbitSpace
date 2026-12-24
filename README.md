<p align="center">
  <img src="src-tauri/icons/icon.png" width="80" alt="OrbitSpace">
</p>

# OrbitSpace

OrbitSpace 帮你在 Windows 上找出占用磁盘空间最多的目录和文件。扫描在本机完成，程序只读取扫描对象，不会替你删除文件。

**[下载 Windows x64 免安装版](https://github.com/Neo1A/OrbitSpace/releases/download/v0.1.0/OrbitSpace-v0.1.0-windows-x64.zip)** · [v0.1.0 预览版说明与 SHA-256](https://github.com/Neo1A/OrbitSpace/releases/tag/v0.1.0)

[使用与排错](docs/guide.md) · [开发与测试](docs/development.md) · [云端分类与清理建议（设计稿）](docs/file-classification.md) · [GPL-3.0-only](LICENSE) · [反馈问题](https://github.com/Neo1A/OrbitSpace/issues)

## 第一次扫描

1. 完整解压 ZIP，保留同目录的 `WebView2Loader.dll`，运行 `OrbitSpace.exe`。如果系统缺少 WebView2，请安装 [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)。
2. 选择盘符，或按 `Ctrl+L` 输入本地目录，例如 `D:\Projects`。选择「普通」，点击「开始扫描」。
3. 按「实际分配」从大到小排序，点击占用最大的文件夹，逐层找到大文件。打开「诊断详情」检查是否有读取错误。

## 选择扫描方式

| 你的目标 | 推荐方式 | 需要注意 |
| --- | --- | --- |
| 查看某个文件夹，或首次了解整盘占用 | 普通 | 直接枚举目录，无需先启用管理员扫描 |
| 重复检查同一个 NTFS 盘符，例如 `C:\` | 快速树（实验性） | 先启用管理员扫描。程序可在本机保存加密索引，复用未变化的目录 |
| 文件刚写入，想重新逐项核对 | 普通 | 等文件写入完成再扫描，减少扫描期间变化带来的偏差 |

## 怎样读懂占用

![OrbitSpace v0.1.0 扫描结果，按实际分配空间从大到小排列](docs/images/results.png)

上图使用示例数据。目录 `C:\Projects` 共占用 **92.29 GB**。其中「视频素材」占 40.04 GB（43.4%），「开发项目」占 24.71 GB（26.8%）。点击「视频素材」即可继续查看其中的大文件。

「逻辑长度」按路径累加文件长度，「实际分配」统计文件占用的磁盘空间，已识别的硬链接只计一次。两列不同，或扫描结果与 Windows 已用空间不一致时，可查阅[统计口径](docs/guide.md#统计口径)和[常见问题](docs/guide.md#常见问题)。

## 项目许可

Copyright © 2026 Neo1A

OrbitSpace 桌面应用（含前端）和 Rust 扫描引擎采用 [GNU 通用公共许可证第 3 版](LICENSE)（`GPL-3.0-only`），仅适用第 3 版。

你可以使用、修改和再分发本软件，包括用于商业用途。分发修改版时，请保留适用的版权与许可声明，标明修改及日期，并按 GPLv3 授权。分发可执行文件时，还须按许可证第 6 条提供对应源码。

本软件不提供任何担保，具体条款见[许可证全文](LICENSE)。第三方组件遵循各自的许可证。
