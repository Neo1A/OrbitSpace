<p align="center">
  <img src="src-tauri/icons/icon.png" width="80" alt="OrbitSpace">
</p>

# OrbitSpace

OrbitSpace 帮你在 Windows 上找出占用磁盘空间最多的目录和文件。扫描在本机完成，程序只读取扫描对象，不会替你删除文件。

**[下载 Windows x64 免安装版](https://github.com/Neo1A/OrbitSpace/releases/download/v0.1.0/OrbitSpace-v0.1.0-windows-x64.zip)** · [v0.1.0 预览版说明与 SHA-256](https://github.com/Neo1A/OrbitSpace/releases/tag/v0.1.0)

[使用与排错](docs/guide.md) · [开发与测试](docs/development.md) · [反馈问题](https://github.com/Neo1A/OrbitSpace/issues)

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

在下图的示例目录中，110 个文件共占用 92.3 MB。「视频素材」占 54.47 MB，约为总量的 59%。从这个文件夹开始查看，就能优先找到影响总量的文件。

![早期界面示例，视频素材占当前目录约 59%](docs/images/results.png)

*截图来自早期版本，当前布局和按钮名称有所调整。*

「逻辑长度」按路径累加文件长度，「实际分配」统计文件占用的磁盘空间，已识别的硬链接只计一次。两列不同，或扫描结果与 Windows 已用空间不一致时，可查阅[统计口径](docs/guide.md#统计口径)和[常见问题](docs/guide.md#常见问题)。

## 项目许可

OrbitSpace 由 Neo1A 独立维护。项目尚未声明整体许可证。
