# 山海 · 森之突袭（SHAN HAI: FOREST RAID）

一款**单文件、可离线双击游玩**的山海经题材 3D 第一人称射击游戏（WebGL / Three.js r160）。
标题卡 → 选行者 → 第一人称战斗 → 结算，世界是**明亮卡通的山海古林孤岛**：混沌之气侵入秘境，上古妖物纷纷苏醒。

> 3D 模型、场景、音频全部程序化生成（无外部模型 / 音频文件）；2D 图标与行者头像由千问 AI 生成后统一压缩为 WebP 内置（提示词见 `art-src/prompts.json`，素材见 `src/art/`）。

![标题界面](docs/screenshots/01-title.png)

## 直接游玩

构建产物不入库，先跑一次构建（Node 22+，无第三方依赖），再双击打开 **`dist/山海森之突袭_V1.html`** 即可（约 1.2 MB，浏览器需支持 WebGL）：

```bash
npm run build:all   # 一次产出单文件版 + 目录版 + Toy 上传包
```

仓库同时提供**目录版**（常规静态站点结构，`index.html` + `assets/`，同样可双击 `index.html` 直接玩，也可以直接丢到任意静态服务器 / 对象存储 / 内网目录里托管）：

```
dist/web/
├── index.html            页面壳（外链引用下面三个资源）
└── assets/
    ├── app.css           70-ui.css + 75-hud.css 合并
    ├── three.min.js      three.js r160
    └── app.js            10 个 JS 模块按序合并
```

两套产物内容同源：单文件版适合「一个文件发给别人、双击即玩」，目录版适合部署到 Web / CDN / 静态托管。

第三套产物 **`dist/toy.zip`** 是给 B站 Toy 的上传包（目录结构与 `dist/web/` 相同），上传方式见下文「发布到 B站 Toy」。

## 玩法

| 操作 | 键位 |
|---|---|
| 移动 | `W A S D` |
| 瞄准 | 鼠标（第一次点击只锁定指针，不会误射；无法锁定指针的环境下可按住左键拖动） |
| 射击 | 鼠标左键（按住连发） |
| 视角灵敏度 | 暂停界面滑条（60%–160%，会记住） |
| 装填 | `R` |
| 冲刺（短暂无敌） | `Shift` |
| 跳跃 | `Space` |
| 灵兽技 | `Q` |
| 暂停 | `Esc` / `P` |
| 选行者 | `←` `→` / `1-4`，`Enter` 出发 |
| 音效开关 / 音量 | 标题界面、暂停界面 |

触屏设备会自动显示虚拟摇杆与 开火 / 装填 / 冲刺 / 跳跃 / 灵兽技 按钮。

## 难度分级

选角界面可选三档难度（默认 **悠然**，暂停界面随时可换，会记住上一次的选择）：

| | 悠然（推荐小朋友 / 新手） | 标准 | 挑战（原版强度） |
|---|---|---|---|
| 妖物生命 / 伤害 | ×0.6 / ×0.45 | ×0.9 / ×0.75 | ×1.15 / ×1.1 |
| 妖物速度 / 攻击间隔 | ×0.85 / ×1.3 | ×0.95 / ×1.1 | 原版 |
| 同屏妖物 / 刷怪范围 | 6 只 / 正前方 180° | 9 只 / 240° | 12 只 / 全向 |
| 玩家生命 / 受击无敌 | ×1.35 / 0.55s | ×1.15 / 0.4s | 原版 / 0.28s |
| 波间回血 | 35% | 22% | 0 |
| 瞄准辅助 | 强吸附 + 命中体 ×1.5 | 弱吸附 | 无 |
| 灵兽自动协助 | 每 4 秒帮打最近的妖物 | — | — |
| 护主复活 | 一次（回半血 + 3s 无敌） | — | — |
| 结算评价门槛 | ×0.8（选简单也能拿 S） | 原版 | ×1.15 |

**目标可见性**（三档都有）：妖物脚下有呼吸光环（普通青绿 / 精英金 / BOSS 朱红）、准星附近的敌人会亮起金色轮廓与锁定角标、受伤或靠近的敌人头顶显示血条、屏幕外的敌人会在画面边缘给出方向箭头与距离、刷怪前 0.8 秒先出现紫色地面涟漪。

## 关卡与角色

**8 波推进 + BOSS**
1. 林间异动（鹿蜀、蜈蚣精）→ 2. 妖群来袭（+鸩鸟）→ 3. 古木伏击（木魅、鸩鸟、玄蜂）→ 4. 玄蜂之刺（+九尾狐）→ 5. 百鬼夜行（魑魅、狰、鲛人）→ 6. 凶兽突袭（狰、玄蜂、赤鱬）→ 7. 凶兽镇守（饕餮、巴蛇、魍魉）→ 8. **混沌之核：混沌（两阶段：弹幕 / 瞬移 / 召唤）**

每个波次间会恢复体力与能量；被击败会进入失败结算，通关按分数给 **S / A / B / C / D** 评价。

**4 位可选行者**

| 行者 | 属性 / 灵兽 | 法器 | 被动 / 灵兽技 |
|---|---|---|---|
| 雷公 LEIGONG | 雷 · 夔牛 | 雷光锤（高速直射） | 聚雷：命中积雷气，满 5 层下一发必暴击 · 天雷引（连锁闪电） |
| 句芒 GOUMANG | 木 · 麒麟 | 灵种杖（5 连发） | 春生：脱战 4 秒后回血 · 万物生（回血 + 减速） |
| 祝融 ZHURONG | 火 · 毕方 | 离火铳（范围爆炸） | 余烬：击杀后 2 秒增伤 40% · 焚天业火（范围爆炎） |
| 玄冥 XUANMING | 水 · 玄武 | 玄水枪（穿透） | 每第 5 发双倍并回血 · 玄冥水盾（3 秒无敌） |

## 技术要点

- **双产物构建**：`node build.mjs` 把 three.js、10 个 JS 模块、2 个 CSS 合并成单文件 `dist/*.html`；`node build.mjs --dir` 生成目录版 `dist/web/`（`index.html` + `assets/{app.css,app.js,three.min.js}`）；`node build.mjs --all` 一次产出两套。`node build.mjs --dev` 生成用 `<script src>` 分文件加载的 `dev.html`，改完刷新即可调试。
- **3D 全程序化 + 卡通渲染 + 2D AI 贴图**：18 只山海异兽 / 4 位行者由几何体拼装成模型并顶点色合批（单模型平均 7 draw call），配 **MeshToonMaterial 四阶卡通材质 + inverted-hull 细墨线描边**（描边复用本体几何、零额外显存，每模型最多给 4 个主要节点挂载以压住 draw call），古林由 InstancedMesh 承载 5200 草 / 589 花 / 46 蘑菇等。`?mat=classic` 可切回原 PBR 材质做对比。2D 图标（18）、行者头像（4）与 3 张界面插画（标题光晕 / 卡片宣纸纹 / S 评价金云环）是千问生成的国风厚涂素材，构建时压成 WebP：单文件版 base64 内联（+约 780KB，仍双击即玩），目录版/Toy 包放 `assets/art/` 走相对路径。叠加用的两张插画在构建期加了径向 alpha 遮罩（否则方形底会盖住界面）。贴图加载失败、超时或断网缺失时，`35-art.js` 自动回退到原来的 Canvas2D 程序化绘制与纯 CSS 渐变，不影响开机。
- **程序化音频**：WebAudio 合成 24 种音效 + 6 套循环音乐（标题 / 古林 / 战斗 / BOSS / 胜利 / 失败），支持静音、音量、菜单压低。
- **性能**：1280×800 集成场景 draw call ≈ 87（主场景 66 + 武器层 21），场景三角形约 67.5 万，真实 GPU 下约 95fps。

## 工程结构

```
.
├── build.mjs              构建脚本（单文件 / 目录版 / dev 三种产物）
├── package.json           npm scripts（build / dev / test / shot）
├── src/
│   ├── index.html         页面壳（占位符注入 CSS/JS）
│   ├── 10-audio.js        PG.audio  程序化音效与音乐
│   ├── 20-world.js        PG.world  山海古林场景（地形/树/水塘/牌坊/祭坛/粒子）
│   ├── 30-models.js       PG.models 模型库核心（DATA / 4 灵兽 / 4 行者 / DSL / API）
│   ├── 32-beasts.js       14 只妖物 3D 模型（注册进 PG.models）
│   ├── 35-art.js          18 个 2D 图标 + 4 位行者半身像（PG.models.art）
│   ├── 40-util.js         PG.util   通用工具
│   ├── 50-game.js         PG.game   玩家/法器/敌人 AI/波次/BOSS/粒子
│   ├── 80-hud.js          战斗 HUD 与触屏控制
│   ├── 85-ui.js           标题/选角/暂停/结算界面
│   ├── 90-main.js         启动、渲染器、光照、输入、主循环
│   ├── 70-ui.css          全屏界面样式
│   ├── 75-hud.css         HUD 样式
│   └── art/               25 张 AI 素材（18 图标 + 4 头像 + 3 界面插画，WebP）
├── art-src/
│   ├── prompts.json       25 条千问提示词（可复现真源）
│   ├── build-art.py       原图 -> WebP（裁方/降采样/USM 锐化/界面图加径向 alpha）
│   ├── contact-sheet.png  图标头像总览
│   └── contact-sheet-b.png 界面插画总览（raw/、raw-b/ 原图不入库）
├── tests/
│   ├── playtest.mjs       无头 Edge 自动对局验收（25 项检查）
│   ├── shot.mjs           无头截图工具
│   └── *.html             各模块自测页（forest / creatures / beasts / art / audio / ui）
├── vendor/three.min.js    three.js r160（构建时内联）
├── docs/
│   ├── MYTHOLOGY.md       中国神话设计规格（id / 命名 / 配色 / 文案）
│   ├── CONTRACT.md        模块契约（API / 分工 / 美术规范）
│   └── screenshots/       验收截图
└── dist/                  构建产物（不入库，由 npm run build* 生成）
    ├── 山海森之突袭_V1.html  单文件成品（双击即玩）
    ├── web/                目录版成品（index.html + assets/，静态托管用）
    ├── toy/                Toy 上传包目录（包根即 index.html）
    └── toy.zip             Toy 上传包（发布页上传这个文件）
```

## 构建与验收

```bash
npm run build        # -> dist/山海森之突袭_V1.html
npm run build:dir    # -> dist/web/（目录版：index.html + assets/）
npm run build:toy    # -> dist/toy/ + dist/toy.zip，并跑一遍 Toy 发布包自检
npm run build:all    # 同时产出单文件版、目录版与 Toy 上传包
npm run check:toy    # 单独复跑 Toy 自检（入口大小 / 后缀白名单 / 相对路径 / 包根结构）
npm run dev          # -> dev.html（分文件加载，调试用）
npm test             # 无头 Edge 自动对局验收（需要安装 Edge）
```

自动化验收（`tests/playtest.mjs`，CDP 驱动，零依赖）覆盖：启动 → 标题 → 键盘进入选角 → 出发 →
战斗命中/击杀/得分 → 受击掉血 → Esc 暂停/继续 → 失败结算 → 重开归零 → 真实打通 8 波 → 胜利结算，
同时统计 draw call / 三角形 / 帧时间并收集所有 JS 错误口径。

## 发布到 B站 Toy

上传 **`dist/toy.zip`** 即可，它已经按平台要求把包根做成 `index.html` + `assets/`；**不要上传 `dist/山海森之突袭_V1.html`**。

原因是平台对上传包有几条硬约束，单文件版不满足：

| 平台约束（见 [Toy 发布 FAQ](https://www.bilibili.com/toy/publish/guide/faq)） | 本项目 |
|---|---|
| 入口 `index.html` 限制 1MB | 单文件版把 three.js 和全部代码内联，约 1.28MB 会超限；Toy 包入口只有约 1KB |
| 压缩包根目录必须有 `index.html` | `dist/toy/` 的根就是入口；直接压 `dist/` 会多套一层目录，页面打不开 |
| 只发布白名单后缀（`.html/.css/.js/.png` 等） | 包内只有 `.html` / `.css` / `.js` |
| 资源必须相对路径（`/assets/...` 会解析到站点根，白屏 / 404） | 全部是 `./assets/...` |
| 整包不超过 50MB | 约 1.3MB |

发布时另外几点：

- **分类建议选「游戏」**：平台对「游戏」分类会自动限制未成年人游玩，和本作的射击玩法匹配；未成年开发者测试阶段可先不选「游戏」。
- **横屏体验更好**：手机竖屏也能玩（会显示一次性的横屏提示），横屏视野完整；若要在 App 内强制横屏 / 沉浸，按 SDK 文档接入 `setContainerMode` 后真机验证。
- **内容合规**：页面没有站外链接、广告、第三方登录，也没有自由输入框（UGC 红线），标题页不交互就能看到内容；3D 模型 / 场景 / 音频全部程序化生成，2D 图标与头像由千问生成并内置为本地 WebP（无运行时外部请求），three.js 为 MIT 许可。
- **改完先自查**：`npm run check:toy` 会按平台的入口大小、后缀白名单、相对路径、包根结构与 zip 内容逐条核对。

## 截图

| | |
|---|---|
| ![选角](docs/screenshots/02-select.png) | ![战斗](docs/screenshots/03-battle.png) |
| 四选一选角 | 古林战斗与 HUD |
| ![暂停](docs/screenshots/04-pause.png) | ![胜利](docs/screenshots/05-win.png) |
| 暂停 | 胜利结算 |

![山海异兽模型总览](docs/screenshots/07-creatures.png)

## 已知说明

- 在无头软件渲染器（SwiftShader）下，`InstancedMesh` + 顶点色的草会出现洋红/青色三角伪影，这是渲染器缺陷；真实 GPU 下颜色正常（已 A/B 验证）。
- 无头截图若在 CSS 入场动画结束前抓取，可能少显示部分界面元素；真实浏览器无此问题。

## License

MIT（见 [LICENSE](LICENSE)）。
