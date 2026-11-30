# citydiorama · 城市沙盘

**把任何地方做成一座能拖动、缩放、点选、分享的像素城市沙盘。** 选一片市中心、一所学校或你住的街区，citydiorama 从
OpenStreetMap 取建筑和楼高，搭出一座微缩模型：有日照和阴影、玻璃幕墙、行道树、路上和停车场里的车、路灯和斑马线。
模型按区块逐块渲染，再无缝拼成一张深度缩放大图，还能导出海报和飞越视频。

[English](README.md) · **在线体验：https://lynshen-team.github.io/citydiorama/**

![旧金山，白天](docs/images/hero.jpg)

| 白天 | 黄昏 | 夜景 | 雪景 |
|---|---|---|---|
| ![](docs/images/day.jpg) | ![](docs/images/dusk.jpg) | ![](docs/images/night.jpg) | ![](docs/images/snow.jpg) |

## 能做什么

- **笔记本就能做。** 2 × 2 公里的市中心（3700 栋楼、3000 棵树、4000 辆车）生成 18000 × 13000 像素的大图，
  每种效果约两分钟。不需要 GPU 服务器，不需要 API key，不用卫星图。
- **分区块渲染，无缝合并。** 每个 512 像素区块单独渲染（2 倍超采样，各自的阳光阴影图）。所有细节都按世界坐标生成，
  阴影图对齐同一套世界网格，相邻区块逐像素一致。地图能做多大只受磁盘限制，不受内存限制。
- **深度缩放网页。** 像地图一样拖动缩放，从整片街区一直放大到窗户和车。
- **分享当前画面。** 链接里带着效果和视角，朋友打开看到的就是你正在看的。
- **像素 / 写实一键切换。** 每张图都有像素画版本（4×4 像素块、每种效果 40 色调色板、有序抖动、深色描边，全图对齐同一套网格，区块照样无缝），也保留写实渲染。
- **点任意一栋楼。** 弹出名字、类型、高度、层数、建成年份、地址，以及 OpenStreetMap 和维基百科链接；楼会高亮描边，分享链接会记住它。
- **多种效果。** 白天、黄昏、夜景（亮灯的窗户、店面、路灯）、雪景，切换时视角不变。
- **海报和飞越视频。** 网页里一键存当前画面；命令行能出打印海报和 MP4 飞越视频。
- **地图墙。** `web/index.html` 列出你做过的所有地图。
- **国内城市实时 3D。** `web/cn.html` 用你自己的高德 Key 实时加载高德官方 3D 地图（含审图号），套沙盘配色；不存图、不导出。

## 快速开始

需要 Node.js 20+ 和 Chromium（Playwright 自带的，或用 `CITYDIORAMA_CHROME` 指定）。

```bash
git clone https://github.com/LynShen-Team/citydiorama && cd citydiorama
npm install
npx playwright install chromium
node bin/citydiorama.mjs build --id kyoto --title "Kyoto" --place "Kyoto Station" --size 1500
npm run serve                       # 打开 http://127.0.0.1:8080/web/
```

要精确范围就用 `--bbox 南,西,北,东` 代替 `--place`。

## 原理

1. **取数据**：一次 Overpass 查询拿到建筑、道路、铁路、水体、用地和树。
2. **建场景**：投影到本地米制坐标，读 `height` / `building:levels` / `roof:shape`，缺楼高的按建筑类型补。地面按 0.25 米、
   每块 512 米分区栅格化：车道、路缘、车道线、路口斑马线、人行道、广场、公园、码头、水面（海面从海岸线泛洪填充）。
   再放行道树、路灯、车道和停车场里的车，以及楼脚的接触阴影。
3. **渲染**：拉伸楼体，加坡屋顶和屋顶设备。立面（楼层、窗、窗框、底商、幕墙、夜里亮灯）在着色器里按世界坐标生成。
   再加上阳光阴影和环境光遮蔽，逐区块渲染。
4. **切图**：512 像素 WebP，Deep Zoom 格式，网页用 OpenSeadragon 浏览。

## 数据和许可

- 代码：MIT。
- 地图数据 © [OpenStreetMap 贡献者](https://www.openstreetmap.org/copyright)，ODbL。渲染图属于「Produced Work」，
  公开展示要保留署名（网页、海报、视频都已自带）。
- 不使用任何卫星图或 3D 实景，它们的条款禁止做衍生作品。
- 默认拒绝中国大陆、香港、澳门、台湾及争议地区附近的范围：这些地方公开展示地图需要审图。详见 [docs/COMPLIANCE.md](docs/COMPLIANCE.md)。

Made by LynShen-Team
