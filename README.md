# 客舱调光窗与相邻照度保障（合成光照台架）

一个纯 Node.js 标准库的**客舱光照台架**：电致变色调光窗（旧 group 共线驱动 / 新 pane 分片驱动）、
阅读灯（direct）、固定照度观测点、带请求的模拟乘客端，以及一个按**实测证据**调度的控制器。
全部亮度与设备均为合成，台架不连接任何真实航空系统。照度单位 lx，时间为虚拟秒。

## 它能回答的问题

- 一片窗的光对多个座位贡献不同、顶灯会洒到邻座时，如何给出座位的**有效光照服务**；
- 驱动回报的目标档位（received）与窗片物理透光、与传感器实测是三个不同事实，何时才算 confirmed；
- 电致变色变深/变浅响应时间不同、外部光束扫过、测点被遮挡、旧驱动离线又重连时，
  哪些座位仍可独立继续、哪些范围必须等实测、何时可以重新安排光源；
- 灯具即时补偿如何在守住邻座屏幕上限的前提下补回阅读下限。

## 目录

- `src/electrochromic.mjs` — 窗片（离散透光档、非对称过渡耗时）与 group/pane 驱动（boot、seq、断连/重连）
- `src/lamp.mjs` — 阅读灯与 direct 驱动（即时输出、可用时间窗、实际输出比回报）
- `src/daylight.mjs` — 外部日光基线与按方位角扫过的光束
- `src/sensor.mjs` — 固定观测点（errLux 误差界、遮挡留痕、样本记录）
- `src/lightfield.mjs` — 合成标定表、真实照度（全知）、模型包络与实测证据区间
- `src/requests.mjs` — 乘客偏好（含 guardUntil 承诺段、expireAt 有效期、版本修订）
- `src/scheduler.mjs` — 两阶段调度：先规划下发（窗片→灯具），采样后按实测分类
- `src/bench.mjs` — 虚拟时钟、事件队列、采样节拍、承诺台账
- `src/scenario.mjs` — 标准长航线场景（两排座位、断连、遮挡、光束、偏好修订、人工补光）
- `src/loader.mjs` — 载入 `data/inputs.json` 同格式来件并对照驱动帧
- `src/server.mjs` / `public/` — 仅监听回环地址的 HTTP/JSON 界面与值班员仪表盘
- `test/` — 设备、引擎、HTTP 三层共 31 个测试

## 关键约定（与 protocol.md 一致）

- `group` 驱动一条线整组同档；`pane` 驱动可分片；`direct` 灯具回报实际输出比。
- 帧先 `received`，再按物理过渡给 `transition`，回稳给 `stable`；同一 `boot` 内 `seq` 单独计数，
  重连产生新 boot 并从 1 重新计数，hello 回报的是**物理真实透光比**。
- 标定 `influence` 是光源 100% 状态对测点的 lux 贡献，窗片另乘外部光系数，灯具按输出比折算。
- 遮挡只让测点失去证明能力，**不会**被当成外部光实际减弱。
- 外部光束扫过某窗片后，该窗片相关测点的旧样本标记为 `daylight-moved`，须用新条件下的样本重新证明。
- 承诺台账只在某请求**真正 confirmed**（有未遮挡实测、读数落在诉求内）时入账，并保存当时光源与样本依据。

## 使用

Node.js 22.14.0，仅用标准库。

```bash
npm ci --offline --ignore-scripts --no-audit   # 核对锁文件
npm run build                                   # 语法检查
npm test                                        # 31 个测试
npm run scenario                                # 跑标准长航线场景并打印关键事实
npm run replay                                  # 载入 data/inputs.json 并对照驱动帧
npm run inspect -- <另一份同格式 JSON>           # 浏览来件类型与条数
npm run serve -- --port 8123                    # 本机仪表盘 http://127.0.0.1:8123
```

HTTP 端点（仅 127.0.0.1）：`/api/state`、`/api/tick?dt=`、`/api/run?until=`、
`/api/request`、`/api/cover`、`/api/lamp`、`/api/driver/disconnect`、`/api/driver/reconnect`、
`/api/ledger`、`/api/frames?device=&stage=`。

## 规划与证据的分工

控制器刻意区分两套判据：

- **规划**用期望照度（模型区间中心）决定档位/灯位，否则保守误差会把物理上可行的解全部否掉；
- **对外证明**用实测样本 ± errLux 与模型包络，只有未遮挡且条件未变的实测能支撑 confirmed。

因此可能出现“规划上可行、但证据仍 waiting/blocked”的中间态——这正是台架要显式呈现的过渡期约束，
而不是把目标档位误当成已达成的服务。
