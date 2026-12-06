// 标准长航线合成场景：两排靠窗座位、共线旧窗组 W1（p1+p2）、
// 可分片新驱动 W2（p3）、三只阅读灯、跨安装期的三个观测点。
// 数值与 data/inputs.json 的合成标定表保持同源。
export function buildScenario() {
  return {
    name: 'long-haul-cabin',
    seed: 20260612,
    fixtures: [
      {
        id: 'W1',
        mode: 'group',
        bootId: 'a3',
        panes: [
          { id: 'p1', levels: [0.25, 0.5, 0.9], clearToDark: 42, darkToClear: 65, azimuth: 20 },
          { id: 'p2', levels: [0.25, 0.5, 0.9], clearToDark: 42, darkToClear: 65, azimuth: 24 },
        ],
      },
      {
        id: 'W2',
        mode: 'pane',
        bootId: 'b1',
        panes: [
          { id: 'p3', levels: [0.18, 0.46, 0.85], clearToDark: 32, darkToClear: 47, azimuth: 38 },
        ],
      },
    ],
    lamps: [
      { id: 'lampA', output: 0.2 },
      { id: 'lampB', output: 0, windows: [{ from: 61, to: 300, capacity: 1 }] },
      { id: 'lampC', output: 0, windows: [{ from: 63, to: 280, capacity: 1 }] },
    ],
    sensors: [
      { id: 's1page', errLux: 12, era: '2016', kind: 'page' },
      { id: 's2screen', errLux: 9, era: '2021', kind: 'screen' },
      { id: 's2window', errLux: 15, era: '2016', kind: 'window' },
    ],
    calibration: [
      {
        // S1 书页：主要受 p1 与自己的 lampA 影响，lampC 为跨排补光。
        id: 's1page',
        errLux: 12,
        influence: { p1: 190, p2: 40, p3: 35, lampA: 180, lampB: 52, lampC: 174 },
      },
      {
        // S2 屏幕：主要受共线 p2 与邻座 lampA 反射影响（灯的邻座反射）。
        id: 's2screen',
        errLux: 9,
        influence: { p1: 30, p2: 152, p3: 31, lampA: 60, lampB: 23, lampC: 7 },
      },
      {
        // S2 窗向：只认真实窗光，任何阅读灯对它都是零贡献。
        id: 's2window',
        errLux: 15,
        influence: { p1: 5, p2: 210, p3: 22, lampA: 0, lampB: 0, lampC: 0 },
      },
    ],
    seats: [
      { id: 'S1', observers: ['s1page'], readingLamp: 'lampA' },
      { id: 'S2', observers: ['s2screen', 's2window'], readingLamp: 'lampB' },
    ],
    daylight: {
      timeline: [
        { at: 0, multiplier: 0.82 },
        { at: 120, multiplier: 1.4 },
        { at: 200, multiplier: 0.68 },
      ],
      // 外部光束在 t=150..210 扫过方位角 15°→45°，峰值 +0.9 系数。
      beam: { start: 150, end: 210, fromAzimuth: 15, toAzimuth: 45, width: 10, peak: 0.9 },
    },
    requests: [
      // S1：阅读持续在 244..336 lx，承诺保持到 260。
      { id: 'K7', at: 20, seat: 'S1', observer: 's1page', lux: [244, 336], kind: 'reading', guardUntil: 260, expireAt: 320 },
      // S2：屏幕可读，上限 118 lx。
      { id: 'K8', at: 20, seat: 'S2', observer: 's2screen', lux: [0, 118], kind: 'screen', guardUntil: 300, expireAt: 320 },
      // S2 同时要看窗外：窗向观测点不低于 65 lx，且窗片不暗于 1 档（与屏幕诉求同刻提出）。
      { id: 'K9', at: 20, seat: 'S2', observer: 's2window', lux: [65, 210], kind: 'view', guardUntil: 280, expireAt: 320, paneMinIndex: 1 },
    ],
    events: [
      // 旧组窗在 t≈20..62 变暗回稳；光束到来前给出稳定窗口。
      { at: 130, type: 'cover', sensor: 's2screen', covered: true },
      { at: 165, type: 'cover', sensor: 's2screen', covered: false },
      // 旧驱动离线：命令不可达，但窗片物理过渡继续；重连按新 boot 重新计数。
      { at: 100, type: 'driver-disconnect', driver: 'W1' },
      { at: 112, type: 'driver-reconnect', driver: 'W1', bootId: 'a4' },
      // 旧窗已回稳后乘客修改屏幕偏好（更严上限），驱动须实际推进新调光。
      {
        at: 135,
        type: 'request',
        request: { id: 'K8b', seat: 'S2', observer: 's2screen', lux: [0, 105], kind: 'screen', guardUntil: 300, expireAt: 320 },
      },
      // 值班员在遮挡期间改用 lampC 给 S1 补光（灯具即时，邻座反射受标定约束）。
      { at: 140, type: 'attendant-lamp', lamp: 'lampC', output: 0.34 },
    ],
  }
}
