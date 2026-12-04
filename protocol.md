# 设备资料

device.mode=group 驱动同一条线上的所有窗片。pane 驱动带目标片及实际透光档。levels 为窗片透过比。先返回 received，新实体状态区间由 settling 和 samples 推得。clearToDark、darkToClear 为各实体模式在虚拟台架的运行特性。同一 boot 下帧序号单独计数。灯具返回实际输出比。
calibration 的 influence 按 source 的 100% 实际状态折算到各测量点，window 来源另乘 exteriorMultiplier。observer 为座位的书页、屏幕或窗向参考点。误差 errLux 对当期装配由传感器声明。obstructions 中 covered 是玻璃以外的遮挡，不可当成外部光实际减弱，样本 data/inputs.json 只写测得事实。requests 给低于或高于某限值的实际座位诉求，guardUntil 为已承诺保持时段的终点。
