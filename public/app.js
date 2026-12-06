// 仪表盘逻辑：轮询台架 API，按座位展示实测证据、约束与下一步动作。
const $ = sel => document.querySelector(sel)
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))

async function api(path, opts) {
  const res = await fetch(path, opts)
  if (!res.ok) throw new Error((await res.json()).error)
  return res.json()
}
const post = (path, body) => api(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

function pill(state) {
  const label = { confirmed: '已确认', waiting: '等待实测', violated: '已违反', blocked: '证据被挡', idle: '空闲', 'no-evidence': '暂无证据' }[state] ?? state
  return `<span class="pill ${esc(state)}">${esc(label)}</span>`
}

function renderSeat(seat) {
  const ev = seat.evidence
  const truth = seat.trueIlluminance.map(t =>
    `${esc(t.observer)} 真实=${t.lux}lx ${t.covered ? '(遮挡中)' : ''}`).join('<br/>')
  const reqs = seat.requests.map(r =>
    `<div><code>${esc(r.id)}</code> ${esc(r.kind)} 目标 [${r.lux.join(', ')}] lx，守到 t=${r.guardUntil}</div>`).join('')
  const actions = seat.nextActions.map(a =>
    `<div>→ ${esc(a.action)} <span class="muted">${esc(a.detail ?? '')}</span></div>`).join('')
  return `<div class="card">
    <h2>座位 ${esc(seat.seat)} ${pill(seat.state)} 独立可继续：<strong>${seat.independent ? '是' : '否'}</strong></h2>
    <div class="muted">诉求</div>${reqs || '<div class="muted">无活跃诉求</div>'}
    <div class="muted" style="margin-top:8px">可证明照度（实测∩标定）</div>
    <div>${ev.provable ? `<strong>[${ev.lo}, ${ev.hi}] lx</strong>` : `<span class="pill blocked">不能证明：${esc(ev.reason)}</span>`}</div>
    <div class="muted" style="margin-top:6px">全知真实值（不作证据）</div><div>${truth}</div>
    <div class="muted" style="margin-top:8px">过渡约束</div>
    <div>${seat.waitReasons.length ? esc(seat.waitReasons.join(' / ')) : '无'}
      ${seat.groupCouplings.map(g => `<div>共线耦合 <code>${esc(g.driver)}</code> → ${g.seats.map(esc).join(', ')}</div>`).join('')}</div>
    <div class="muted" style="margin-top:8px">下一步可兑现</div>${actions}
  </div>`
}

function renderDrivers(snap) {
  $('#drivers').innerHTML = snap.drivers.map(d => `
    <div style="margin-bottom:10px">
      <strong>${esc(d.id)}</strong> <code>${esc(d.mode)}</code> boot=${esc(d.boot)}#${d.seq}
      <span class="pill ${d.online ? 'confirmed' : 'violated'}">${d.online ? '在线' : '断连'}</span>
      ${d.panes.map(p => `<div style="margin-left:8px">
        ${esc(p.id)}：档 ${p.levelIndex}→目标 ${p.targetIndex}，透光 ${p.transmission}
        ${p.inTransition ? `<span class="pill waiting">${esc(p.direction)} 剩 ${Math.ceil(p.remaining)}s</span>` : '<span class="pill confirmed">稳定</span>'}
        <div class="bar"><i style="width:${Math.round(p.transmission * 100)}%"></i></div>
      </div>`).join('')}
    </div>`).join('')
}

function renderLamps(snap) {
  const sweep = snap.daylight.sweep
  $('#lamps').innerHTML = `
    <div>外部光基线 ${snap.daylight.base}；光束 ${sweep.active ? `扫过中，中心方位角 ${sweep.center.toFixed(1)}°` : '无'}</div>
    ${snap.lamps.lamps.map(l => `<div style="margin-top:6px"><code>${esc(l.id)}</code> 输出 ${l.output}
      <span class="pill ${l.available ? 'confirmed' : 'blocked'}">${l.available ? '可用' : '时间窗外'}</span>
      <div class="bar"><i style="width:${Math.round(l.output * 100)}%"></i></div></div>`).join('')}`
}

function renderControls(snap) {
  const drivers = snap.drivers.map(d => d.id)
  const sensors = [...new Set(snap.sensors.map(s => s.id))]
  const lamps = snap.lamps.lamps.map(l => l.id)
  $('#controls').innerHTML = `
    <select id="cSensor">${sensors.map(s => `<option>${s}</option>`).join('')}</select>
    <button class="secondary" onclick="cover(true)">遮挡测点</button>
    <button class="secondary" onclick="cover(false)">解除遮挡</button>
    <select id="cLamp">${lamps.map(s => `<option>${s}</option>`).join('')}</select>
    <input id="cOut" type="number" min="0" max="1" step="0.1" value="0.5" />
    <button class="secondary" onclick="lampSet()">值班员调灯</button>
    <select id="cDriver">${drivers.map(s => `<option>${s}</option>`).join('')}</select>
    <button class="secondary" onclick="drv(false)">断连驱动</button>
    <button class="secondary" onclick="drv(true)">重连驱动</button>
    <input id="rSeat" placeholder="座位" value="S1" /><input id="rObs" placeholder="观测点" value="s1page" />
    <input id="rLo" type="number" placeholder="下限" value="250" /><input id="rHi" type="number" placeholder="上限" value="330" />
    <button onclick="newReq()">乘客提偏好</button>`
}

async function cover(covered) { await api('/api/cover', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sensor: $('#cSensor').value, covered }) }); refresh() }
async function lampSet() { await post('/api/lamp', { lamp: $('#cLamp').value, output: Number($('#cOut').value) }); refresh() }
async function drv(reconnect) {
  const driver = $('#cDriver').value
  if (reconnect) await post('/api/driver/reconnect', { driver, bootId: `${driver}-boot-${Math.floor(Math.random() * 1e5)}` })
  else await post('/api/driver/disconnect', { driver })
  refresh()
}
async function newReq() {
  await post('/api/request', { id: `K-${Date.now() % 100000}`, seat: $('#rSeat').value, observer: $('#rObs').value, lux: [Number($('#rLo').value), Number($('#rHi').value)], kind: 'range', guardUntil: 0 })
  refresh()
}
window.cover = cover; window.lampSet = lampSet; window.drv = drv; window.newReq = newReq

function renderMeta(snap) {
  $('#clock').textContent = snap.t
  $('#seats').innerHTML = snap.seats.map(renderSeat).join('')
  renderDrivers(snap); renderLamps(snap); renderControls(snap)
  const r = snap.plan?.reschedule
  $('#reschedule').innerHTML = r ? `<table>
    <tr><th>重排时机</th><th>当前是否成立</th></tr>
    <tr><td>驱动重连</td><td>${r.onDriverReconnect ? '等待中（有驱动离线）' : '—'}</td></tr>
    <tr><td>窗片回稳</td><td>${r.onPaneSettled ? '等待实测' : '已稳定'}</td></tr>
    <tr><td>测点解除遮挡</td><td>${r.onObserverUncover ? '有测点被挡' : '—'}</td></tr>
    <tr><td>外部光束扫过</td><td>${r.daylightSweepActive ? '进行中，旧证据作废' : '无'}</td></tr>
  </table>` : ''
  $('#ledger').innerHTML = snap.ledgerTail.map(e =>
    `<div>t=${e.at} ${esc(e.seat)} <code>${esc(e.requestId)}</code> 实测区间 [${e.range.join(', ')}] lx ` +
    `独立=${e.independent} 依据=${e.evidenceBasis.map(b => esc(b.observer ?? b.sampleAt)).join(',')}</div>`).reverse().join('')
  $('#frames').innerHTML = snap.frames.map(f =>
    `<div>t=${f.at} ${esc(f.device)} ${esc(f.boot)}#${f.seq} ${esc(f.stage)} ${f.actual ? JSON.stringify(f.actual) : f.targets ? JSON.stringify(f.targets) : ''}</div>`).reverse().join('')
}

async function refresh() { renderMeta(await api('/api/state')) }
$('#tick').onclick = async () => { await api('/api/tick?dt=1'); refresh() }
$('#tick10').onclick = async () => { await api('/api/tick?dt=10'); refresh() }
$('#run').onclick = async () => {
  const until = Number($('#until').value)
  if (until > 0) { await api(`/api/run?until=${until}`); refresh() }
}
refresh().catch(e => alert(e.message))
