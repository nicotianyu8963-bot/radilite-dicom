# RadiLite · TAVR DICOM 轻量浏览与导出工作台

> **在线直接使用（HTTPS · 纯本地零上传）**：https://nicotianyu8963-bot.github.io/radilite-dicom/

纯前端、零上传的轻量级 DICOM 影像浏览器（简化版 RadiAnt），专为 **TAVR 术中/术后 DSA 动态造影与 CTA 切片**浏览、脱敏裁剪及学术汇报素材导出而设计。

## 核心特性
- **100% 本地隐私安全**：所有 DICOM 解析、解码与视频编码均在浏览器本地内存完成，影像文件绝不上传至任何服务器。
- **整文件夹拖入**：递归解析多层目录及无 `.dcm` 后缀的临床光盘/PACS 文件，自动分组为 **DSA 多帧造影** 与 **CTA 切片序列**，兼容未压缩、JPEG Lossless、JPEG Baseline 与 RLE。
- **RadiAnt 风格深色工作台**：左侧展示缩略图、帧数/原生帧率、**C 臂投照角度（LAO/RAO、CRA/CAU）**与采集时间；支持亮度/对比度拖拽与 CTA 快捷窗宽窗位预设。
- **隐私脱敏与边缘遮罩**：导出默认严格剥离患者信息；支持一键「边缘遮罩」遮挡机器烧录在像素边缘的病人水印及自由画幅裁剪，并可一键同步至全部序列。
- **MacBook 汇报友好导出**：
  - **标准 H.264 MP4**：WebCodecs 硬件加速封装，兼容 Keynote / PowerPoint / QuickTime / 微信，支持 `0.25x–2x` 变速与自定义 FPS；
  - **256 级无频闪 GIF**：针对医学灰阶影像采用全局锁定的 256/128/64 级线性灰阶调色盘，无色带、无帧间频闪；
  - **图片与批量导出**：支持当前帧 `PNG/JPG`、区间帧打包 `ZIP` 以及左侧多选批量导出，可选左下角保留 C 臂体位角度。

## 仓库目录说明
- `src/core/dicom/`：DICOM Part 10 解析、文件夹递归导入、多编码解码（JPEG Lossless / Baseline / RLE / Uncompressed）、LRU 帧缓存与 VOI 渲染
- `src/core/export/`：标准 H.264 MP4（`mp4-muxer` + WebCodecs）、无频闪 256 级灰阶 GIF（`gifenc`）、PNG/JPG 与批量 ZIP 导出引擎
- `src/components/`：RadiAnt 风格界面组件（`SeriesSidebar`、`DicomViewport`、`TimelineDeck`、`ExportDrawer`）
- `scripts/build-singlefile.mjs`：打包单文件离线 HTML 的构建脚本
- `standalone/RadiLite.html`：预编译好的单文件离线版（下载后可直接用浏览器打开）

## 本地开发与构建
```bash
npm install
npm run dev           # 启动本地开发服务器
npm run build         # 构建生产静态包 (dist/)
npm run build:single  # 构建单文件离线版 (standalone/RadiLite.html)
```
