// 乘客偏好请求（乘客自有设备提出）。
// lux: [下限, 上限]；screen 保护诉求一般上限优先，reading 诉求下限优先，
// view 诉求挂在窗向观测点上并带有最低窗片档位偏好。
// guardUntil：已承诺保持时段的终点（protocol.md），期间调度器不得主动破坏。
export class RequestStore {
  constructor() {
    this.requests = []
    this.revisions = [] // 偏好被新版本替换的留痕
  }

  add(req, at) {
    const stored = {
      id: req.id,
      rev: 1,
      at,
      seat: req.seat,
      observer: req.observer,
      lux: [...req.lux],
      kind: req.kind ?? 'range',
      // guardUntil 为承诺保持时段终点；expireAt 之后诉求本身到期，不再约束调度。
      guardUntil: req.guardUntil ?? at,
      expireAt: req.expireAt ?? (req.guardUntil ? req.guardUntil + 40 : Infinity),
      paneMinIndex: req.paneMinIndex ?? null,
      device: req.device ?? 'pax-device',
      status: 'active',
    }
    // 只替换同一座位、同一观测点的旧诉求（例如屏幕偏好改版）；
    // 同座位的屏幕与窗向诉求是不同物理量，必须并存。
    const prior = this.requests.find(r =>
      r.seat === stored.seat && r.status === 'active' && r.observer === stored.observer)
    if (prior) {
      prior.status = 'superseded'
      prior.supersededAt = at
      stored.rev = prior.rev + 1
      stored.guardUntil = Math.max(stored.guardUntil, prior.guardUntil)
      this.revisions.push({ at, seat: stored.seat, from: prior.id, to: stored.id })
    }
    this.requests.push(stored)
    return stored
  }

  active(seat = null, at = Infinity) {
    return this.requests.filter(r =>
      r.status === 'active' && r.expireAt >= at &&
      (seat === null || r.seat === seat))
  }

  // 当前仍在承诺保持时段内的诉求。
  guardedAt(t) {
    return this.requests.filter(r => r.status === 'active' && r.guardUntil > t && r.expireAt >= t)
  }

  snapshot() {
    return this.requests.map(r => ({ ...r, lux: [...r.lux] }))
  }
}
