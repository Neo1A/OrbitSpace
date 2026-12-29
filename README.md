<p align="center">
  <img src="src-tauri/icons/icon.png" width="80" alt="OrbitSpace">
</p>

# OrbitSpace

OrbitSpace 帮你在 Windows 上找出占用磁盘空间最多的目录和文件。扫描在本机完成，程序只读取扫描对象，不会替你删除文件。

**[下载 Windows x64 免安装版](https://github.com/Neo1A/OrbitSpace/releases/download/v0.4.0/OrbitSpace-v0.4.0-windows-x64.zip)** · [v0.4.0  发布说明与 SHA-256](https://github.com/Neo1A/OrbitSpace/releases/tag/v0.4.0)

[使用与排错](docs/guide.md) · [开发与测试](docs/development.md) · [Enterprise 目录建议](docs/enterprise-classification-v0.4.0.md) · [GPL-3.0-only](LICENSE) · [反馈问题](https://github.com/Neo1A/OrbitSpace/issues)

![新版扫描结果，深色模式，使用模拟数据](docs/images/results-v040.png)

## 第一次扫描

1. 完整解压 ZIP，保留同目录的 `WebView2Loader.dll`，运行 `OrbitSpace.exe`。如果系统缺少 WebView2，请安装 [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)。
2. 选择盘符，或按 `Ctrl+L` 输入本地目录，例如 `D:\Projects`。选择「普通」，点击「开始扫描」。
3. 按「实际分配」从大到小排序，点击占用最大的文件夹，逐层找到大文件。点击底栏的扫描模式或错误计数查看诊断。

![磁盘概览与扫描位置，浅色模式](docs/images/overview-v040.png)

## 选择扫描方式

| 你的目标 | 推荐方式 | 需要注意 |
| --- | --- | --- |
| 查看某个文件夹，或首次了解整盘占用 | 普通 | 直接枚举目录，无需先启用管理员扫描 |
| 重复检查同一个 NTFS 盘符，例如 `C:\` | 快速树（实验性） | 先启用管理员扫描。程序可在本机保存加密索引，复用未变化的目录 |
| 文件刚写入，想重新逐项核对 | 普通 | 等文件写入完成再扫描，减少扫描期间变化带来的偏差 |

## 怎样读懂占用

结果页顶部显示当前目录及子目录的占用。分布条、矩形图和环图都可以切换「本页」和「全目录」。筛选不会改变占比的分母。「其余占用」是未单列项的合计，不能下钻。

底栏的错误、估算和跳过覆盖整次扫描。截图中的 3.89 秒是 USN 恢复用时，不能用来衡量首次扫描速度。

「逻辑长度」按路径累加文件长度，「实际分配」统计文件占用的磁盘空间，已识别的硬链接只计一次。两列不同，或扫描结果与 Windows 已用空间不一致时，可查阅[统计口径](docs/guide.md#统计口径)和[常见问题](docs/guide.md#常见问题)。

## 搜索与智能分析

按 `Ctrl+F` 过滤当前目录。打开「报告搜索」可以跨子目录查找大文件，在「更多筛选」中限定扩展名、大小和修改日期。

![报告搜索与当前行操作](docs/images/search-v040.png)

「智能分析」默认在本地汇总文件类型和已识别目录。切换到「目录建议」后，可登录 Enterprise，预览并确认核对内容。软件特征可能透露使用的软件，核对时不会发送路径、文件名或文件内容。

![智能分析中的文件分类与已识别目录](docs/images/analysis-v040.png)

以上界面使用模拟数据。下载包的 SHA-256 为 `970dbed237bf12178491173e431a5d0e522b5da608e34336523120d85613de7b`。

## 项目许可

Copyright © 2026 Neo1A

OrbitSpace 桌面应用（含前端）和 Rust 扫描引擎采用 [GNU 通用公共许可证第 3 版](LICENSE)（`GPL-3.0-only`），仅适用第 3 版。

你可以使用、修改和再分发本软件，包括用于商业用途。分发修改版时，请保留适用的版权与许可声明，标明修改及日期，并按 GPLv3 授权。分发可执行文件时，还须按许可证第 6 条提供对应源码。

本软件不提供任何担保，具体条款见[许可证全文](LICENSE)。第三方组件遵循各自的许可证。
