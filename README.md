# VITRINE · 展柜

> **复古游戏前端 · 完整方案与实机演示**  
> 跨平台（Windows / Linux / macOS / Android）· 本地优先 · 拟真 3D 展馆与黑胡桃木藏品库房 · 支持 Windows 16:9 窗口化与 RP Duo 等双屏扩展

---

## 视觉演示（v0.4 / v0.5 渲染图例）

| 01 · 门厅（首页） | 02 · 展馆（抽象暗场展台） |
| :---: | :---: |
| ![01-home](./需求/mockups/01-home.jpg) | ![02-hall](./需求/mockups/02-hall.jpg) |
| **03 · 库房（多行无栏杆柜架）** | **04 · 3D 开盒选版（多区卡带滑出）** |
| ![03-archive-wall](./需求/mockups/03-archive-wall.jpg) | ![04-variant](./需求/mockups/04-variant.jpg) |
| **05 · 库房（单行近景推近横移）** | **06 · 作品详情与箱说检视（真实刮削）** |
| ![05-archive-salon](./需求/mockups/05-archive-salon.jpg) | ![06-detail-manual](./需求/mockups/06-detail-manual.jpg) |

---

## 项目核心文档

- **完整设计规格与技术架构方案**：[需求/VITRINE-完整方案.md](./需求/VITRINE-完整方案.md)（v0.5）
  - **Windows 16:9 窗口化规范**（§4.9.1）：默认 1600×900 居中启动、16:9 等比拖拽锁定、预设快捷档位（720p/900p/1080p/1440p）与 Per-Monitor V2 高 DPI 矢量缩放。
  - **多比例动态视锥管线**（§3.3 & §4.9.2）：涵盖 21:9 超宽、16:9 标准、16:10 掌机（Steam Deck）、4:3 复古方屏与 1:1 正方屏的自适应动态 FOV。
  - **双屏与多显示器扩展架构**（§4.10）：面向 Retroid Pocket Duo（RP Duo）、AYANEO Flip DS 与 PC 双显示器；首创**上屏纯净 3D 展陈大幕 + 下屏触控目录与 1984 原版双页扫描说明书（PDF 翻阅台）**双屏角色分工，预留全套软硬件桥接抽象接口。
- **视觉演示图高清归档**：`./需求/mockups/`
- **本地刮削库与真实媒体目录**：`./roms/` 与 `./scraper/`
