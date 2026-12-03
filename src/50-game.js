/* 50-game.js — 核心玩法：玩家、武器、敌人 AI、波次、BOSS、粒子、镜头（Lead）
   依赖：THREE、PG.util、PG.audio、PG.ui、PG.world、PG.models
   对外：PG.game.CHARS / init / start / pause / resume / stop / restart / state */
(() => {
  const PG = (window.PG = window.PG || {});
  const TAU = Math.PI * 2;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const lerp = (a, b, t) => a + (b - a) * t;
  const rand = (a, b) => a + Math.random() * (b - a);
  const pick = (a) => a[(Math.random() * a.length) | 0];
  const nowS = () => performance.now() / 1000;

  // ============================ 手感参数（集中调参） ============================
  // 射击手感全部走这一张表：改数值不用翻业务代码。
  const FEEL = {
    // 每发后坐脉冲（rad）：离火铳/灵种杖重，雷光锤/玄水枪轻快
    kick: { t_bolt: 0.030, t_leaf: 0.085, t_ember: 0.075, t_tide: 0.032 },
    // 每发的左右交替幅度（rad）
    kickSide: { t_bolt: 0.010, t_leaf: 0.026, t_ember: 0.022, t_tide: 0.010 },
    // 回正弹簧：k 刚度 / c 阻尼（c ≈ 2√k 为临界阻尼，越大回正越"跟手"）
    springK: 110,
    springC: 19,
    recoilDecay: 9,      // 脉冲量（控制 FOV / 视模后退）的衰减速度
    shakeShot: 0.045,    // 每发镜头抖动
    shakeHit: 0.014,     // 命中抖动
    shakeCrit: 0.032,    // 暴击抖动
    // 命中顿帧（秒）：只压缩世界时间，镜头与 HUD 不受影响
    hitstop: { hit: 0.018, crit: 0.032, kill: 0.055, boss: 0.030 },
    hitstopMax: 0.09,
    hitstopScale: 0.12,
    // 连发音量递增，停火后回落
    volStep: 0.06,
    volMax: 0.25,
    volRelax: 2.2,
    dryDelay: 0.28,      // 空仓后延迟自动装填（留出"咔"的反馈时间）
    flashTime: 0.07,
  };

  // ============================ 角色配置 ============================
  const CHARS = [
    {
      id: 't_bolt', cn: '雷公', en: 'LEIGONG', type: 'lei', color: '#ffd93d', colorHex: 0xffd93d,
      partner: 'kui', partnerCn: '夔牛',
      weapon: '雷光锤', weaponShort: '雷光锤',
      passive: '聚雷：命中累积雷气，满 5 层下一发必定暴击',
      ult: '天雷引：连锁闪电，劈中 8 米内最多 6 只妖物',
      hp: 100, speed: 1.06,
      gun: { dmg: 15, rate: 0.115, pellets: 1, spread: 0.005, speed: 108, ammoMax: 36, reload: 0.9, splash: 0, pierce: 0, crit: 2.0, projColor: 0xffe66b },
    },
    {
      id: 't_leaf', cn: '句芒', en: 'GOUMANG', type: 'mu', color: '#8ed36a', colorHex: 0x8ed36a,
      partner: 'qilin', partnerCn: '麒麟',
      weapon: '灵种杖', weaponShort: '灵种杖',
      passive: '春生：脱战 4 秒后缓慢回复体力',
      ult: '万物生：灵雨护体，回血并减速周围妖物',
      hp: 110, speed: 1.0,
      gun: { dmg: 12, rate: 0.62, pellets: 5, spread: 0.05, speed: 62, ammoMax: 12, reload: 1.15, splash: 0, pierce: 1, crit: 1.8, projColor: 0x9ef06b },
    },
    {
      id: 't_ember', cn: '祝融', en: 'ZHURONG', type: 'huo', color: '#ff8a3d', colorHex: 0xff8a3d,
      partner: 'bifang', partnerCn: '毕方',
      weapon: '离火铳', weaponShort: '离火铳',
      passive: '余烬：击杀后 2 秒内伤害 +40%',
      ult: '焚天业火：以自身为中心的爆炎新星，范围灼烧',
      hp: 120, speed: 0.94,
      gun: { dmg: 46, rate: 0.44, pellets: 1, spread: 0.008, speed: 58, ammoMax: 10, reload: 1.3, splash: 2.8, pierce: 0, crit: 1.7, projColor: 0xff9a3c },
    },
    {
      id: 't_tide', cn: '玄冥', en: 'XUANMING', type: 'shui', color: '#5ab8f0', colorHex: 0x5ab8f0,
      partner: 'xuanwu', partnerCn: '玄武',
      weapon: '玄水枪', weaponShort: '玄水枪',
      passive: '潮汐：每第 5 发伤害翻倍并回复 2 点体力',
      ult: '玄冥水盾：3 秒无敌，冲开周围所有敌人',
      hp: 105, speed: 1.03,
      gun: { dmg: 19, rate: 0.155, pellets: 1, spread: 0.004, speed: 96, ammoMax: 42, reload: 1.05, splash: 0, pierce: 2, crit: 1.8, projColor: 0x6fd8ff },
    },
  ];

  // ============================ 敌人配置 ============================
  const ENEMIES = {
    lushu: { hp: 30, spd: 2.0, dmg: 7, cd: 1.5, ai: 'melee', score: 60, y: 0 },
    wugong: { hp: 28, spd: 2.3, dmg: 6, cd: 2.2, ai: 'ranged', range: 24, projSpd: 17, score: 70 },
    zhen: { hp: 24, spd: 3.0, dmg: 6, cd: 1.9, ai: 'flyer', y: 1.4, score: 70 },
    mumei: { hp: 42, spd: 1.7, dmg: 9, cd: 1.7, ai: 'melee', score: 80 },
    xuanfeng: { hp: 46, spd: 3.1, dmg: 9, cd: 1.5, ai: 'ranged', range: 30, projSpd: 26, score: 110 },
    zheng: { hp: 62, spd: 2.7, dmg: 14, cd: 2.9, ai: 'dash', score: 130 },
    jiuwei: { hp: 44, spd: 2.6, dmg: 9, cd: 1.3, ai: 'strafe', score: 100 },
    jiaoren: { hp: 58, spd: 1.6, dmg: 5, cd: 2.4, ai: 'sing', score: 120 },
    chimei: { hp: 34, spd: 2.2, dmg: 9, cd: 2.0, ai: 'float', y: 1.3, score: 120, ghost: true },
    wangliang: { hp: 78, spd: 2.0, dmg: 13, cd: 2.6, ai: 'teleport', score: 190, ghost: true },
    chiru: { hp: 50, spd: 1.4, dmg: 8, cd: 1.8, ai: 'ranged', range: 22, projSpd: 19, score: 100 },
    taotie: { hp: 300, spd: 1.05, dmg: 22, cd: 2.6, ai: 'heavy', score: 500, kind: 'elite', scale: 1.08 },
    bashe: { hp: 210, spd: 1.3, dmg: 18, cd: 2.2, ai: 'ranged', range: 34, projSpd: 15, score: 450, kind: 'elite', scale: 1.05 },
    hundun: { hp: 1500, spd: 2.1, dmg: 20, cd: 2.0, ai: 'boss', score: 3000, kind: 'boss', scale: 1.15 },
  };
  const CN = {
    lushu: '鹿蜀', wugong: '蜈蚣精', zhen: '鸩鸟', mumei: '木魅', xuanfeng: '玄蜂',
    zheng: '狰', jiuwei: '九尾狐', jiaoren: '鲛人', chimei: '魑魅', wangliang: '魍魉',
    chiru: '赤鱬', taotie: '饕餮', bashe: '巴蛇', hundun: '混沌',
  };

  // ============================ 难度 ============================
  // 三档：悠然（默认，小朋友 / 新手）、标准、挑战（原版强度）。
  // 数值全部是「相对原版基准的倍率」，挑战档 = 原版手感，方便随时回退。
  const DIFFS = {
    easy: {
      id: 'easy', cn: '悠然', en: 'EASY', color: '#8ed36a',
      desc: '妖物更慢更轻 · 灵兽自动帮忙 · 护主复活一次',
      enemyHp: 0.6, enemyDmg: 0.45, enemySpd: 0.85, enemyCd: 1.3, eProjSpd: 0.65,
      maxAlive: 6, spawnNear: [12, 20], spawnArc: Math.PI,
      playerHp: 1.35, invuln: 0.55, waveHeal: 0.35,
      revive: true, aimAssist: 3.5, hitScale: 1.5, autoHelp: true,
      bossHp: 0.6, bossFan: 5, scoreMul: 0.8,
    },
    normal: {
      id: 'normal', cn: '标准', en: 'NORMAL', color: '#e8b33a',
      desc: '节奏舒展 · 有挑战，但不会手忙脚乱',
      enemyHp: 0.9, enemyDmg: 0.75, enemySpd: 0.95, enemyCd: 1.1, eProjSpd: 0.85,
      maxAlive: 9, spawnNear: [15, 26], spawnArc: Math.PI * 4 / 3,
      playerHp: 1.15, invuln: 0.4, waveHeal: 0.22,
      revive: false, aimAssist: 1.2, hitScale: 1, autoHelp: false,
      bossHp: 0.9, bossFan: 9, scoreMul: 1,
    },
    hard: {
      id: 'hard', cn: '挑战', en: 'HARD', color: '#d0432e',
      desc: '原版强度 · 妖物四面来袭，只靠走位与枪法',
      enemyHp: 1.15, enemyDmg: 1.1, enemySpd: 1, enemyCd: 1, eProjSpd: 1,
      maxAlive: 12, spawnNear: [18, 32], spawnArc: Math.PI * 2,
      playerHp: 1, invuln: 0.28, waveHeal: 0,
      revive: false, aimAssist: 0, hitScale: 1, autoHelp: false,
      bossHp: 1, bossFan: 14, scoreMul: 1.15,
    },
  };
  const DIFF_ORDER = ['easy', 'normal', 'hard'];
  const DIFF_DEFAULT = 'easy';

  // ============================ 玩法模式 ============================
  // 普通：8 波通关（原版）。无尽：波次无限，每 8 波算一轮，轮次越高越难。
  const MODES = {
    normal: { id: 'normal', cn: '普通', desc: '8 波通关 · 见好就收' },
    endless: { id: 'endless', cn: '无尽', desc: '一直打下去 · 每轮更难' },
  };
  const MODE_ORDER = ['normal', 'endless'];
  const MODE_DEFAULT = 'normal';

  const ENDLESS = {
    wavesPerRound: 8,
    // 每轮比上一轮多出来的倍率（轮 1 = 基准，不加成）
    hp: 0.55, dmg: 0.22, spd: 0.06, cd: 0.05, drip: 0.08, score: 0.3,
    cap: { hp: 6, dmg: 3, spd: 1.45, cd: 0.6, drip: 0.45, score: 3.2 },
    maxAdd: 4,        // 每波最多追加多少只
    maxAliveAdd: 1,   // 每轮同屏上限 +1
    maxAliveCap: 16,
    // 每击败一次混沌的"山海馈赠"
    gift: { dmg: 0.08, spd: 0.04, reload: 0.06, hp: 0.08, maxLv: 10 },
    bestKey: 'shfr.endless.best',
    // 越往后混入的高阶妖物池
    pool: [
      ['zhen', 'mumei'], ['xuanfeng', 'jiuwei'], ['zheng', 'chiru'],
      ['chimei', 'jiaoren'], ['wangliang', 'bashe'], ['taotie'],
    ],
  };

  // ============================ 波次 ============================
  const WAVES = [
    { name: '林间异动', tip: '山里的灵气乱了……有东西在盯着我们！先瞄准脚下有光环的妖物！', list: [['lushu', 4], ['wugong', 2]] },
    { name: '妖群来袭', tip: '它们被混沌之气侵蚀了，别心软！', list: [['lushu', 4], ['wugong', 4], ['zhen', 3]] },
    { name: '古木伏击', tip: '左边的古木在动——树魅在聚气！', list: [['mumei', 4], ['zhen', 3], ['xuanfeng', 2]] },
    { name: '玄蜂之刺', tip: '混沌之气越来越浓，别停下！', list: [['xuanfeng', 5], ['jiuwei', 3], ['wugong', 4]] },
    { name: '百鬼夜行', tip: '雾里……有东西在飘。', list: [['chimei', 4], ['jiuwei', 3], ['zheng', 2], ['jiaoren', 2]] },
    { name: '凶兽突袭', tip: '迅捷的凶兽来了，用冲刺闪避！', list: [['zheng', 4], ['xuanfeng', 4], ['chiru', 3]] },
    { name: '凶兽镇守', tip: '两只凶兽守在祭坛前——集中火力！', list: [['taotie', 1], ['bashe', 1], ['wangliang', 2], ['mumei', 4]] },
    { name: '混沌之核', tip: '那……那是混沌？它竟没有面目！', list: [['hundun', 1]], boss: true },
  ];
  const WAVE_TOTAL = WAVES.length;

  // ============================ 运行时状态 ============================
  const G = {
    state: { mode: 'idle', wave: 0, waveTotal: WAVE_TOTAL, score: 0, combo: 0, comboMax: 0, time: 0, boss: null },
    scene: null, camera: null, renderer: null, vmScene: null, vmCamera: null,
    player: null, char: null, view: null, world: null,
    waves: null, enemies: [], projectiles: [], eprojectiles: [], fx: [],
    pending: [], focus: null,
    diff: DIFFS[DIFF_DEFAULT], diffId: DIFF_DEFAULT, sens: 1,
    playMode: MODE_DEFAULT, round: 1, giftLv: 0,
    gift: { dmg: 1, spd: 1, reload: 1, hp: 1 },
    best: { wave: 0, score: 0 },
    mats: {}, texes: {},
    hitstop: 0,
    onEnd: null,
  };

  // ============================ 纹理工具 ============================
  function glowTexture(inner, outer) {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const x = c.getContext('2d');
    const g = x.createRadialGradient(32, 32, 0, 32, 32, 32);
    g.addColorStop(0, inner);
    g.addColorStop(0.35, outer);
    g.addColorStop(1, 'rgba(255,255,255,0)');
    x.fillStyle = g;
    x.fillRect(0, 0, 64, 64);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }
  function getGlow() {
    if (!G.texes.glow) G.texes.glow = glowTexture('rgba(255,255,255,1)', 'rgba(255,255,255,.55)');
    return G.texes.glow;
  }
  function ringTexture(color) {
    const key = 'ring' + color;
    if (G.texes[key]) return G.texes[key];
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const x = c.getContext('2d');
    x.strokeStyle = color;
    x.lineWidth = 9;
    x.shadowColor = color;
    x.shadowBlur = 16;
    x.beginPath();
    x.arc(64, 64, 48, 0, TAU);
    x.stroke();
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    G.texes[key] = t;
    return t;
  }
  const hexStr = (hex) => '#' + hex.toString(16).padStart(6, '0');

  // ============================ 玩家 ============================
  function makePlayer(char) {
    return {
      pos: new THREE.Vector3(0, 0, 22),
      vel: new THREE.Vector3(),
      yaw: 0, pitch: 0,
      hp: Math.round(char.hp * G.diff.playerHp), hpMax: Math.round(char.hp * G.diff.playerHp),
      speed: 5.4 * char.speed,
      eye: 1.62, onGround: true, vy: 0,
      fireCd: 0, ammo: char.gun.ammoMax, reloading: false, reloadT: 0,
      recoil: 0, bloom: 0, camShake: 0,
      recoilVis: 0, recoilVel: 0, recoilSide: 0, recoilSideVel: 0, recoilDir: 1,
      shotStreak: 0, shotStreakT: 0, dryT: 0, dryCd: 0, flashT: 0,
      dashCd: 0, dashT: 0, dashDir: new THREE.Vector3(), invuln: 0,
      ultCd: 0, ultMax: 13,
      charge: 0, emberT: 0, tideCount: 0, outT: 0,
      bobT: 0, bobAmt: 0, strafeLean: 0, hurtT: 0, dead: false,
      shieldT: 0, slowT: 0,
      kills: 0, shots: 0, hits: 0, reviveUsed: false, helpCd: 3.0,
    };
  }

  // ============================ 第一人称手持法器 ============================
  // 山海国风"伏魔法器"：青铜六棱主体 + 鎏金环节 + 朱砂缠绳 + 玉珠核心 + 铜钱挂饰
  function buildViewmodel(char) {
    const root = new THREE.Group();
    root.name = 'viewmodel';
    const bodyMat = new THREE.MeshStandardMaterial({ color: 0x8a7a5a, roughness: 0.42, metalness: 0.35 });
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x4a4436, roughness: 0.5, metalness: 0.3 });
    const goldMat = new THREE.MeshStandardMaterial({ color: 0xe8b33a, roughness: 0.35, metalness: 0.55 });
    const jadeMat = new THREE.MeshStandardMaterial({ color: 0x8fd8c0, roughness: 0.18, metalness: 0.02 });
    const accentMat = new THREE.MeshStandardMaterial({ color: char.colorHex, roughness: 0.28, metalness: 0.06, emissive: char.colorHex, emissiveIntensity: 0.7 });
    const glassMat = new THREE.MeshStandardMaterial({ color: 0xbfead8, roughness: 0.1, metalness: 0, transparent: true, opacity: 0.6, emissive: 0x2f9e8f, emissiveIntensity: 0.4 });

    // 主身：六棱青铜筒（朝 -Z），仿古礼器握柄
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.082, 0.34, 6), bodyMat);
    body.rotation.x = Math.PI / 2;
    body.position.set(0, 0, -0.08);
    root.add(body);
    // 鎏金环节
    for (const z of [-0.2, 0.02, 0.14]) {
      const band = new THREE.Mesh(new THREE.CylinderGeometry(0.086, 0.086, 0.028, 12), goldMat);
      band.rotation.x = Math.PI / 2; band.position.set(0, 0, z); root.add(band);
    }
    // 前端吞口
    const muzzle = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.082, 0.1, 8), darkMat);
    muzzle.rotation.x = Math.PI / 2; muzzle.position.set(0, 0, -0.3); root.add(muzzle);
    // 前端法环（属性色光）
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.062, 0.012, 8, 24), accentMat);
    ring.position.set(0, 0, -0.355); root.add(ring);
    // 法环内三枚玉片（云雷纹意象）
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * TAU;
      const jade = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.006, 0.052), jadeMat);
      jade.position.set(Math.cos(a) * 0.042, Math.sin(a) * 0.042, -0.352);
      jade.rotation.z = a + Math.PI / 2;
      root.add(jade);
    }
    // 玉珠核心（顶部玉匣）
    const core = new THREE.Mesh(new THREE.SphereGeometry(0.056, 16, 12), glassMat);
    core.position.set(0, 0.072, -0.05); root.add(core);
    const coreBall = new THREE.Mesh(new THREE.SphereGeometry(0.038, 16, 12), accentMat);
    coreBall.position.set(0, 0.072, -0.05); root.add(coreBall);
    // 顶部提梁（鎏金）
    const handle = new THREE.Mesh(new THREE.TorusGeometry(0.05, 0.011, 6, 18, Math.PI), goldMat);
    handle.position.set(0, 0.125, 0.02); handle.rotation.y = Math.PI / 2; root.add(handle);
    // 后部玉管
    const tank = new THREE.Mesh(new THREE.CapsuleGeometry(0.052, 0.085, 6, 14), jadeMat);
    tank.rotation.x = Math.PI / 2; tank.position.set(0, 0, 0.17); root.add(tank);
    // 握把 + 朱砂缠绳
    const grip = new THREE.Mesh(new THREE.CapsuleGeometry(0.038, 0.15, 5, 12), darkMat);
    grip.position.set(0, -0.15, 0.1); grip.rotation.x = 0.3; root.add(grip);
    for (let i = 0; i < 4; i++) {
      const wrap = new THREE.Mesh(new THREE.TorusGeometry(0.041, 0.007, 5, 14), new THREE.MeshStandardMaterial({ color: 0xd0432e, roughness: 0.8 }));
      wrap.position.set(0, -0.19 + i * 0.038, 0.09 + i * 0.013);
      wrap.rotation.x = 0.3 + Math.PI / 2; root.add(wrap);
    }
    // 属性法器头（四位行者各不相同）
    if (char.type === 'lei') {
      // 雷公：雷纹方锤
      const ham = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.13, 0.16), bodyMat);
      ham.position.set(0, 0, -0.34); root.add(ham);
      const stud = new THREE.Mesh(new THREE.SphereGeometry(0.03, 10, 8), goldMat);
      stud.position.set(0.07, 0, -0.34); root.add(stud);
    } else if (char.type === 'mu') {
      // 句芒：灵芝杖头
      const gourdU = new THREE.Mesh(new THREE.SphereGeometry(0.05, 12, 10), new THREE.MeshStandardMaterial({ color: 0x8ed36a, roughness: 0.5 }));
      gourdU.position.set(0, 0.075, -0.33); root.add(gourdU);
      const gourdD = new THREE.Mesh(new THREE.SphereGeometry(0.037, 12, 10), new THREE.MeshStandardMaterial({ color: 0x6aa83a, roughness: 0.5 }));
      gourdD.position.set(0, 0.02, -0.33); root.add(gourdD);
      const leaf = new THREE.Mesh(new THREE.SphereGeometry(0.05, 10, 8), new THREE.MeshStandardMaterial({ color: 0x7ec850, roughness: 0.6 }));
      leaf.scale.set(1.5, 0.35, 0.8); leaf.position.set(0.05, 0.09, -0.31); leaf.rotation.z = -0.4; root.add(leaf);
    } else if (char.type === 'huo') {
      // 祝融：离火盆口
      const bowl = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.06, 0.09, 12), bodyMat);
      bowl.position.set(0, 0.02, -0.35); root.add(bowl);
      for (let i = 0; i < 3; i++) {
        const a = (i / 3) * TAU;
        const flame = new THREE.Mesh(new THREE.ConeGeometry(0.024, 0.07, 8), accentMat);
        flame.position.set(Math.cos(a) * 0.045, 0.085, -0.35 + Math.sin(a) * 0.045); root.add(flame);
      }
    } else {
      // 玄冥：玉璧蛇首
      const bi = new THREE.Mesh(new THREE.TorusGeometry(0.075, 0.018, 8, 24), jadeMat);
      bi.position.set(0, 0.02, -0.35); root.add(bi);
      const snake = new THREE.Mesh(new THREE.ConeGeometry(0.026, 0.09, 8), new THREE.MeshStandardMaterial({ color: 0x4fb9c9, roughness: 0.38 }));
      snake.position.set(0, 0.1, -0.35); snake.rotation.x = 0.5; root.add(snake);
    }
    // 侧挂铜钱（外圆内方）+ 朱砂系绳
    const coin = new THREE.Group();
    const coinBody = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.042, 0.012, 20), goldMat);
    coinBody.rotation.x = Math.PI / 2;
    const hole = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.022, 0.03), darkMat);
    coin.add(coinBody, hole);
    coin.position.set(0.072, -0.055, 0.06);
    root.add(coin);
    const cord = new THREE.Mesh(new THREE.CylinderGeometry(0.005, 0.005, 0.075, 5), new THREE.MeshStandardMaterial({ color: 0xd0432e, roughness: 0.75 }));
    cord.position.set(0.072, -0.012, 0.06); root.add(cord);

    root.traverse((o) => { if (o.isMesh) { o.castShadow = false; o.frustumCulled = false; o.renderOrder = 2; } });

    const flash = new THREE.Sprite(new THREE.SpriteMaterial({
      map: getGlow(), color: char.colorHex, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false,
    }));
    flash.scale.set(0.85, 0.85, 1);
    flash.position.set(0, 0, -0.42);
    flash.renderOrder = 3;
    root.add(flash);

    const ringFx = new THREE.Sprite(new THREE.SpriteMaterial({
      map: ringTexture(hexStr(char.colorHex)), color: 0xffffff, transparent: true, opacity: 0,
      blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false,
    }));
    ringFx.scale.set(0.45, 0.45, 1);
    ringFx.position.set(0, 0, -0.4);
    ringFx.renderOrder = 3;
    root.add(ringFx);

    // 灵兽：左下角小小的一只
    let buddy = null;
    try {
      const m = PG.models && PG.models.make ? PG.models.make(char.partner) : null;
      if (m) {
        buddy = m.group;
        const s = 0.42 / (m.height || 0.8);
        buddy.scale.setScalar(s);
        buddy.position.set(-1.95, -0.86, -1.9);
        buddy.traverse((o) => { if (o.isMesh) { o.castShadow = false; o.frustumCulled = false; o.renderOrder = 2; } });
        root.add(buddy);
      }
    } catch (e) { buddy = null; }

    root.scale.setScalar(0.42);
    return { root, flash, ringFx, buddy, core, barrel: muzzle, accentMat, bodyMat, basePos: new THREE.Vector3(0.4, -0.3, -1.02) };
  }

  // ============================ 粒子 / 特效 ============================
  function spawnSpark(pos, color, count, power, life) {
    for (let i = 0; i < count; i++) {
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({
        map: getGlow(), color, transparent: true, opacity: 1, blending: THREE.AdditiveBlending, depthWrite: false,
      }));
      sp.position.copy(pos);
      const a = rand(0, TAU), e = rand(-0.3, 1);
      const sp2 = rand(1.5, 6) * (power || 1);
      G.scene.add(sp);
      G.fx.push({ type: 'spark', obj: sp, vx: Math.cos(a) * sp2, vy: e * sp2, vz: Math.sin(a) * sp2, life: (life || 0.5) * rand(0.7, 1.3), t: 0, grav: -6, scale: rand(0.12, 0.3) });
    }
  }
  function spawnRing(pos, color, size, life) {
    const m = new THREE.Sprite(new THREE.SpriteMaterial({
      map: ringTexture(hexStr(color)), color: 0xffffff, transparent: true, opacity: 0.9,
      blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    m.position.copy(pos);
    m.scale.setScalar(size || 0.6);
    G.scene.add(m);
    G.fx.push({ type: 'ring', obj: m, life: life || 0.35, t: 0, size: size || 0.6 });
  }
  function spawnBeamFX(from, to, color, life) {
    const dist = from.distanceTo(to) || 1;
    const geo = new THREE.CylinderGeometry(0.05, 0.02, dist, 5, 1, true);
    const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false });
    const m = new THREE.Mesh(geo, mat);
    m.position.copy(from).lerp(to, 0.5);
    m.lookAt(to);
    m.rotateX(Math.PI / 2);
    G.scene.add(m);
    G.fx.push({ type: 'beam', obj: m, life: life || 0.18, t: 0 });
  }
  function updateFx(dt) {
    for (let i = G.fx.length - 1; i >= 0; i--) {
      const f = G.fx[i];
      f.t += dt;
      const k = f.t / f.life;
      if (k >= 1) {
        if (f.obj.parent) f.obj.parent.remove(f.obj);
        if (f.obj.geometry) f.obj.geometry.dispose();
        if (f.obj.material) f.obj.material.dispose();
        G.fx.splice(i, 1);
        continue;
      }
      if (f.type === 'spark') {
        f.vy += f.grav * dt;
        f.obj.position.x += f.vx * dt;
        f.obj.position.y += f.vy * dt;
        f.obj.position.z += f.vz * dt;
        const s = f.scale * (1 - k * 0.6);
        f.obj.scale.set(s, s, 1);
        f.obj.material.opacity = 1 - k;
      } else if (f.type === 'ring') {
        const s = f.size * (0.3 + k * 1.9);
        f.obj.scale.set(s, s, 1);
        f.obj.material.opacity = (1 - k) * 0.9;
      } else if (f.type === 'beam') {
        f.obj.material.opacity = (1 - k) * 0.9;
      }
    }
  }

  // ============================ 弹体 ============================
  function makeProjMesh(color, size) {
    const g = new THREE.Group();
    const core = new THREE.Mesh(new THREE.SphereGeometry(size, 10, 8), new THREE.MeshBasicMaterial({ color: 0xffffff }));
    const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: getGlow(), color, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false }));
    glow.scale.setScalar(size * 7);
    g.add(core, glow);
    return g;
  }
  // 曳光：两枚渐隐光点拖在弹丸后方（Sprite 始终朝向相机，不会因视角变细而消失）
  function addTracer(group, color, size) {
    for (let i = 1; i <= 2; i++) {
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({
        map: getGlow(), color, transparent: true, opacity: 0.42 / i,
        blending: THREE.AdditiveBlending, depthWrite: false,
      }));
      sp.scale.setScalar(Math.max(0.05, size * (6.2 - i * 1.7)));
      sp.position.set(0, 0, -i * 0.32);
      group.add(sp);
    }
  }

  function fireProjectile(from, dir, gun, dmgMul, isEnemy, colorOverride) {
    const color = colorOverride != null ? colorOverride : (isEnemy ? 0xff5a5a : gun.projColor);
    const size = isEnemy ? 0.16 : 0.13;
    const mesh = makeProjMesh(color, size);
    mesh.position.copy(from);
    if (!isEnemy) {
      // 弹丸整体朝向飞行方向，曳光才会"拖在后面"
      try {
        addTracer(mesh, color, size);
        mesh.lookAt(from.clone().add(dir));
      } catch (e) {}
    }
    G.scene.add(mesh);
    const spd = isEnemy ? (gun.projSpd || 20) : gun.speed;
    const p = {
      mesh, pos: from.clone(), prev: from.clone(), dir: dir.clone().normalize(),
      speed: spd, dmg: 0, life: isEnemy ? 3.2 : 2.0, t: 0, isEnemy,
      splash: isEnemy ? 0 : (gun.splash || 0), pierce: isEnemy ? 0 : (gun.pierce || 0),
      hitSet: new Set(), color: color, radius: size,
    };
    p.dmg = isEnemy ? (gun.dmg || 8) * dmgMul : gun.dmg * dmgMul;
    (isEnemy ? G.eprojectiles : G.projectiles).push(p);
    return p;
  }

  function updateProjectiles(dt) {
    for (let i = G.projectiles.length - 1; i >= 0; i--) {
      const p = G.projectiles[i];
      p.prev.copy(p.pos);
      p.pos.addScaledVector(p.dir, p.speed * dt);
      p.t += dt;
      p.mesh.position.copy(p.pos);
      let dead = false;
      for (const e of G.enemies) {
        if (!e.alive || p.hitSet.has(e.id)) continue;
        const c = e.hitCenter, r = e.hitRadius * (G.diff.hitScale || 1);
        const abx = p.pos.x - p.prev.x, aby = p.pos.y - p.prev.y, abz = p.pos.z - p.prev.z;
        const acx = c.x - p.prev.x, acy = c.y - p.prev.y, acz = c.z - p.prev.z;
        const ab2 = abx * abx + aby * aby + abz * abz || 1e-6;
        let tt = (acx * abx + acy * aby + acz * abz) / ab2;
        tt = clamp(tt, 0, 1);
        const px = p.prev.x + abx * tt - c.x, py = p.prev.y + aby * tt - c.y, pz = p.prev.z + abz * tt - c.z;
        if (px * px + py * py + pz * pz <= r * r) {
          const hitPoint = new THREE.Vector3(p.prev.x + abx * tt, p.prev.y + aby * tt, p.prev.z + abz * tt);
          const head = hitPoint.y > c.y + r * 0.45;
          damageEnemy(e, p.dmg * (head ? 1.55 : 1), hitPoint, head ? 'crit' : 'hit');
          spawnSpark(hitPoint, p.color, 6, 1.0, 0.35);
          spawnRing(hitPoint, p.color, 0.5, 0.25);
          p.hitSet.add(e.id);
          if (p.splash > 0) {
            splashDamage(hitPoint, p.splash, p.dmg * 0.55, e.id);
            spawnRing(hitPoint, p.color, p.splash * 1.2, 0.32);
          }
          if (p.pierce > 0) p.pierce--; else dead = true;
          if (dead) break;
        }
      }
      if (!dead && (p.t > p.life || p.pos.length() > (G.world ? G.world.radius + 8 : 100))) dead = true;
      if (dead) killProj(p, i, G.projectiles);
    }
    const pl = G.player;
    for (let i = G.eprojectiles.length - 1; i >= 0; i--) {
      const p = G.eprojectiles[i];
      p.prev.copy(p.pos);
      p.pos.addScaledVector(p.dir, p.speed * dt);
      p.t += dt;
      p.mesh.position.copy(p.pos);
      let dead = false;
      if (pl && !pl.dead) {
        const pc = new THREE.Vector3(pl.pos.x, pl.pos.y + 1.0, pl.pos.z);
        if (p.pos.distanceTo(pc) < 0.55 + p.radius) {
          if (pl.invuln <= 0) {
            hurtPlayer(p.dmg, p.pos);
            spawnSpark(p.pos, 0xff6b5a, 8, 1.1, 0.4);
          }
          dead = true;
        }
      }
      if (!dead && (p.t > p.life || p.pos.y < -0.5 || p.pos.length() > (G.world ? G.world.radius + 10 : 100))) dead = true;
      if (dead) killProj(p, i, G.eprojectiles);
    }
  }
  function killProj(p, i, arr) {
    if (p.mesh.parent) p.mesh.parent.remove(p.mesh);
    p.mesh.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); });
    arr.splice(i, 1);
  }
  function splashDamage(center, radius, dmg, skipId) {
    for (const e of G.enemies) {
      if (!e.alive || e.id === skipId) continue;
      const d = e.pos.distanceTo(center);
      if (d < radius + e.hitRadius) {
        const f = 1 - clamp(d / (radius + e.hitRadius), 0, 1) * 0.6;
        damageEnemy(e, dmg * f, e.hitCenter.clone(), 'splash');
      }
    }
  }

  // ============================ 敌人 ============================
  let enemyIdSeq = 1;
  let fallbackGeo = null;
  function fallbackModel(color) {
    if (!fallbackGeo) fallbackGeo = new THREE.SphereGeometry(0.5, 14, 12);
    const g = new THREE.Group();
    const m = new THREE.Mesh(fallbackGeo, new THREE.MeshStandardMaterial({ color: color || 0x99cc66, roughness: 0.6 }));
    m.position.y = 0.5;
    m.castShadow = true;
    g.add(m);
    return { group: g, height: 1.0, radius: 0.5, update() {} };
  }

  const AURA_COLOR = { enemy: 0x7fe0a0, elite: 0xffd66b, boss: 0xff6b4a };
  // 脚下光环：让妖物在草丛 / 远处也能一眼看见（纯提示，不参与受击）
  function makeAura(e) {
    const col = AURA_COLOR[e.kind] || AURA_COLOR.enemy;
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({
      map: ringTexture(hexStr(col)), color: 0xffffff, transparent: true, opacity: 0.5,
      blending: THREE.AdditiveBlending, depthWrite: false, fog: false,
    }));
    const s = e.kind === 'boss' ? 4.2 : e.kind === 'elite' ? 2.2 : 1.15;
    sp.scale.set(s, s, 1);
    sp.position.set(e.pos.x, 0.06, e.pos.z);
    sp.renderOrder = 1;
    G.scene.add(sp);
    return sp;
  }

  // 受击闪白 / 准星聚焦呼吸光，统一走材质自发光，避免额外的描边 draw call
  function updateEnemyGlow(e, t) {
    const flash = e.flash > 0.02;
    const focus = e.focus;
    const pulse = 0.55 + Math.sin(t * 6 + e.id) * 0.35;
    for (const m of e.mats) {
      if (!m.emissive) continue;
      if (flash) {
        m.emissive.setHex(0xffffff);
        if (m.emissiveIntensity !== undefined) m.emissiveIntensity = 1.6;
      } else if (focus) {
        m.emissive.setHex(0xffc94a);
        if (m.emissiveIntensity !== undefined) m.emissiveIntensity = pulse;
      } else {
        const base = m.userData.baseEmissive;
        if (base != null) m.emissive.setHex(base);
        if (m.emissiveIntensity !== undefined) m.emissiveIntensity = m.userData.baseEmissiveI == null ? 1 : m.userData.baseEmissiveI;
      }
    }
  }

  function makeEnemy(id, x, z, opt) {
    opt = opt || {};
    const def = ENEMIES[id] || ENEMIES.lushu;
    let model = null;
    try { model = (PG.models && PG.models.make) ? PG.models.make(id) : null; } catch (e) { model = null; }
    if (!model || !model.group) model = fallbackModel();
    const group = model.group;
    const scale = (def.scale || 1) * (opt.scale || 1);
    group.scale.multiplyScalar(scale);
    group.rotation.y = 0;
    const height = (model.height || 1) * scale;
    const radius = Math.max(0.35, (model.radius || 0.45) * scale);
    group.position.set(x, def.y || 0, z);
    G.scene.add(group);

    const mats = [];
    group.traverse((o) => {
      if (!o.isMesh) return;
      o.castShadow = true;
      if (Array.isArray(o.material)) o.material = o.material.map((mm) => { const c = mm.clone(); mats.push(c); return c; });
      else if (o.material) { const c = o.material.clone(); o.material = c; mats.push(c); }
    });

    const d = G.diff;
    const boss = def.kind === 'boss';
    // 无尽：在难度之上再叠一层轮次倍率（普通模式 tier 为 null，等价于 1）
    const tier = isEndless() ? endlessMul(G.round) : null;
    const tHp = tier ? tier.hp : 1, tDmg = tier ? tier.dmg : 1;
    const tSpd = tier ? tier.spd : 1, tCd = tier ? tier.cd : 1;
    const hp = Math.max(1, Math.round(def.hp * (opt.hpMul || 1) * (boss ? d.bossHp : d.enemyHp) * tHp));
    // 材质自发光基线：用于「受击闪白 / 准星聚焦呼吸光」
    for (const m of mats) {
      if (!m.emissive) continue;
      m.userData.baseEmissive = m.emissive.getHex();
      m.userData.baseEmissiveI = m.emissiveIntensity == null ? 1 : m.emissiveIntensity;
    }
    const e = {
      id: enemyIdSeq++, type: id, def, group, model, mats,
      pos: new THREE.Vector3(x, def.y || 0, z),
      hp, hpMax: hp, alive: true, radius, height,
      hitRadius: Math.max(0.55, radius * 1.3),
      hitCenter: new THREE.Vector3(x, (def.y || 0) + height * 0.5, z),
      // 难度生效后的实际数值（AI 一律读这些字段，不再直接读 def）
      spd: def.spd * d.enemySpd * tSpd,
      cdMax: def.cd * d.enemyCd * tCd,
      dmg: (def.dmg || 8) * d.enemyDmg * tDmg,
      range: def.range || 26,
      projSpd: (def.projSpd || 20) * d.eProjSpd,
      dashSpeed: 17 * d.enemySpd * tSpd,
      cd: rand(0.6, 1.6) * d.enemyCd * tCd, state: 'spawn', flash: 0,
      yOff: 0, anim: rand(0, 10), spawnT: 0, dying: 0, slow: 0,
      dashT: 0, dashCd: 0, dashDir: new THREE.Vector3(), teleT: 2.5,
      windT: 0, alert: 0, focus: false, aura: null,
      kind: def.kind || 'enemy',
    };
    if (def.ghost) for (const m of mats) { if (m.transparent !== undefined) { m.transparent = true; m.opacity = 0.72; } }
    e.aura = makeAura(e);
    spawnRing(new THREE.Vector3(x, 0.1, z), 0x8a6ac8, 1.4, 0.5);
    G.enemies.push(e);
    return e;
  }

  function damageEnemy(e, dmg, hitPoint, kind) {
    if (!e.alive) return;
    if (e.state === 'spawn' && e.spawnT < 0.2) return;
    const pl = G.player;
    let mult = 1;
    if (pl && pl.emberT > 0) mult *= 1.4;
    dmg = Math.max(1, Math.round(dmg * mult * (G.dmgMul || 1) * (G.gift ? G.gift.dmg : 1)));
    e.hp -= dmg;
    e.flash = 0.09;
    if (hitPoint && pl) {
      const kx = e.pos.x - pl.pos.x, kz = e.pos.z - pl.pos.z;
      const kl = Math.hypot(kx, kz) || 1;
      const push = e.kind === 'boss' ? 0.04 : e.kind === 'elite' ? 0.12 : 0.3;
      e.pos.x += (kx / kl) * push;
      e.pos.z += (kz / kl) * push;
    }
    if (pl) {
      pl.hits++;
      addCombo(kind === 'crit' ? 2 : 1);
      const isCrit = kind === 'crit' || kind === 'splash';
      // 命中音按距离衰减：远处的敌人打起来声音更薄、更远
      const near = hitPoint ? clamp(1 - pl.pos.distanceTo(hitPoint) / 42, 0.3, 1) : 1;
      if (PG.audio) PG.audio.sfx(isCrit ? 'crit' : 'hit', { vol: (isCrit ? 0.5 : 0.46) * near, rate: rand(0.95, 1.05) });
      pl.camShake = Math.min(0.4, pl.camShake + (isCrit ? FEEL.shakeCrit : FEEL.shakeHit));
      hitstop(isCrit ? 'crit' : 'hit');
      showDamageText(hitPoint, dmg, kind);
      if (G.char && G.char.id === 't_bolt') pl.charge = Math.min(5, pl.charge + 1);
      if (G.char && G.char.id === 't_tide') pl.tideCount = (pl.tideCount + 1) % 5;
    }
    if (PG.ui && PG.ui.hitmarker) PG.ui.hitmarker(kind === 'crit' || kind === 'splash' ? 'crit' : 'hit');
    if (e.hp <= 0) killEnemy(e);
  }

  function showDamageText(pos, dmg, kind) {
    if (!pos || !PG.ui || !PG.ui.damageNumber || !G.camera) return;
    const v = pos.clone();
    v.y += 0.35;
    const p = PG.util.project(v, G.camera, window.innerWidth, window.innerHeight);
    if (!p) return;
    PG.ui.damageNumber(p.x + rand(-8, 8), p.y, String(dmg), kind === 'crit' ? 'crit' : kind === 'splash' ? 'splash' : 'dmg');
  }

  function killEnemy(e) {
    if (!e.alive) return;
    if (G.focus === e) G.focus = null;
    e.alive = false;
    e.dying = 0.5;
    e.state = 'dying';
    const pl = G.player;
    const gain = e.def.score || 60;
    const comboMul = 1 + Math.min(2.5, G.state.combo * 0.05);
    G.state.score += Math.round(gain * comboMul);
    if (pl) {
      pl.kills++;
      if (G.char && G.char.id === 't_ember') pl.emberT = 2.0;
      pl.ammo = Math.min(G.char.gun.ammoMax, pl.ammo + 1);
    }
    addCombo(3);
    const col = e.kind === 'boss' ? 0xffb04a : e.kind === 'elite' ? 0xe8b33a : 0x9ef06b;
    spawnSpark(e.hitCenter.clone(), col, e.kind === 'boss' ? 60 : e.kind === 'elite' ? 26 : 12, e.kind === 'boss' ? 2.4 : 1.2, 0.9);
    spawnRing(e.pos.clone().setY(0.15), col, e.kind === 'boss' ? 4 : 1.6, 0.55);
    hitstop(e.kind === 'boss' ? 'boss' : 'kill');
    if (PG.ui && PG.ui.hitmarker) PG.ui.hitmarker('kill', e.kind === 'boss' ? 1.6 : 1.2);
    if (PG.audio) PG.audio.sfx('kill', { vol: e.kind === 'enemy' ? 0.5 : 0.85 });
    if (PG.ui && PG.ui.killfeed) PG.ui.killfeed('击败 ' + (CN[e.type] || e.type) + '  +' + gain, e.kind === 'boss' ? 'boss' : e.kind === 'elite' ? 'elite' : 'kill');
    if (e.kind === 'boss') {
      G.state.boss = null;
      if (isEndless()) endlessBossReward();
      else setTimeout(() => winGame(), 900);
    }
  }

  // 无尽：击败混沌 → 「山海馈赠」玩家成长，然后进入下一轮
  function endlessBossReward() {
    const pl = G.player;
    const g = ENDLESS.gift;
    G.giftLv = Math.min(g.maxLv, G.giftLv + 1);
    G.gift = {
      dmg: 1 + g.dmg * G.giftLv,
      spd: 1 + g.spd * G.giftLv,
      reload: Math.max(0.55, 1 - g.reload * G.giftLv),
      hp: 1 + g.hp * G.giftLv,
    };
    if (pl) {
      pl.hpMax = Math.round(G.char.hp * G.diff.playerHp * G.gift.hp);
      pl.hp = pl.hpMax;
      pl.ammo = G.char.gun.ammoMax;
      pl.reloading = false;
      pl.speed = 5.4 * G.char.speed * G.gift.spd;
    }
    G.state.score += 3000 * (1 + Math.min(2.5, G.state.combo * 0.05));
    saveBest();
    if (PG.ui) {
      if (PG.ui.banner) {
        PG.ui.banner('山海馈赠 · 第 ' + G.giftLv + ' 层',
          '伤害 +' + Math.round(g.dmg * G.giftLv * 100) + '% · 移速 +' + Math.round(g.spd * G.giftLv * 100) + '% · 体力上限 +' + Math.round(g.hp * G.giftLv * 100) + '%', 2600);
      }
      if (PG.ui.toast) PG.ui.toast('混沌已净化，下一轮更难，也更强！', 2200);
    }
    if (PG.audio) PG.audio.sfx('levelup', { vol: 0.9 });
  }

  // ---- 无尽最佳纪录（localStorage） ----
  function loadBest() {
    try {
      const raw = window.localStorage.getItem(ENDLESS.bestKey);
      if (raw) {
        const o = JSON.parse(raw) || {};
        G.best = {
          wave: Math.max(0, Math.round(Number(o.wave) || 0)),
          score: Math.max(0, Math.round(Number(o.score) || 0)),
        };
      }
    } catch (e) {}
    return G.best;
  }
  function saveBest() {
    if (!isEndless()) return false;
    const wave = Math.max(0, Math.round(G.state.wave || 0));
    const score = Math.max(0, Math.round(G.state.score || 0));
    let improved = false;
    if (wave > G.best.wave) { G.best.wave = wave; improved = true; }
    if (score > G.best.score) { G.best.score = score; improved = true; }
    if (improved) {
      try { window.localStorage.setItem(ENDLESS.bestKey, JSON.stringify(G.best)); } catch (e) {}
    }
    return improved;
  }

  function meleeAttack(e, mul) {
    const pl = G.player;
    if (!pl) return;
    const d = Math.hypot(pl.pos.x - e.pos.x, pl.pos.z - e.pos.z);
    if (d > 2.6 + e.radius) return;
    if (pl.invuln > 0 || pl.dashT > 0) return;
    hurtPlayer((e.dmg || e.def.dmg || 8) * (mul || 1), e.pos.clone().setY(1.0));
    spawnSpark(new THREE.Vector3(pl.pos.x, 1.1, pl.pos.z), 0xff6b5a, 8, 0.9, 0.35);
  }

  function rangedAttack(e, mul) {
    const pl = G.player;
    if (!pl) return;
    const from = new THREE.Vector3(e.pos.x, e.pos.y + e.height * 0.6 + (e.yOff || 0), e.pos.z);
    const aim = new THREE.Vector3(pl.pos.x, pl.pos.y + 1.0, pl.pos.z);
    const d = from.distanceTo(aim);
    const tt = d / (e.projSpd || 20);
    aim.x += pl.vel.x * tt * 0.6;
    aim.z += pl.vel.z * tt * 0.6;
    const dir = aim.sub(from).normalize();
    fireProjectile(from, dir, { dmg: (e.dmg || 8) * (mul || 1), projSpd: e.projSpd || 20 }, 1, true, 0xff6a5a);
    if (PG.audio) PG.audio.sfx('shot_alt', { vol: 0.2, rate: 0.7 });
  }

  function singAttack(e) {
    const pl = G.player;
    if (!pl) return;
    spawnRing(e.pos.clone().setY(0.4), 0xff9fd0, 2.4, 0.6);
    if (PG.audio) PG.audio.sfx('heal', { vol: 0.3, rate: 0.6 });
    if (pl.pos.distanceTo(e.pos) < 7) {
      pl.slowT = 2.5;
      if (PG.ui && PG.ui.toast) PG.ui.toast('鲛人的歌声让你脚步沉滞…', 1600);
    }
  }

  function updateBoss(e, dt, t, dist, nx, nz) {
    const pl = G.player;
    if (!pl) return;
    const phase2 = e.hp < e.hpMax * 0.5;
    e.cd -= dt;
    const spd = e.spd * (phase2 ? 1.5 : 1);
    e.pos.y = 0.55 + Math.sin(t * 1.4) * 0.25;
    if (dist > 7) { e.pos.x += nx * spd * dt; e.pos.z += nz * spd * dt; }
    else if (dist < 4) { e.pos.x -= nx * spd * dt; e.pos.z -= nz * spd * dt; }
    if (e.cd <= 0) {
      const mode = Math.floor(rand(0, phase2 ? 4 : 3));
      if (mode === 0) {
        const from = new THREE.Vector3(e.pos.x, e.pos.y + e.height * 0.6, e.pos.z);
        const aim = new THREE.Vector3(pl.pos.x, pl.pos.y + 1.0, pl.pos.z);
        const base = aim.clone().sub(from).normalize();
        for (let i = -1; i <= 1; i++) {
          const dir = base.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), i * 0.13);
          fireProjectile(from.clone(), dir, { dmg: e.dmg * 0.6, projSpd: e.projSpd * 1.2 }, 1, true, 0xff9a4a);
        }
        if (PG.audio) PG.audio.sfx('boss_roar', { vol: 0.5, rate: 1.5 });
        e.cd = phase2 ? 1.5 : 2.2;
      } else if (mode === 1) {
        const n = phase2 ? G.diff.bossFan + 5 : G.diff.bossFan;
        const from = new THREE.Vector3(e.pos.x, e.pos.y + e.height * 0.7, e.pos.z);
        for (let i = 0; i < n; i++) {
          const a = (i / n) * TAU + t;
          fireProjectile(from.clone(), new THREE.Vector3(Math.cos(a), rand(-0.05, 0.05), Math.sin(a)), { dmg: e.dmg * 0.45, projSpd: e.projSpd * 0.8 }, 1, true, 0xffb04a);
        }
        spawnRing(e.pos.clone().setY(e.pos.y + 0.5), 0xffb04a, 3.2, 0.6);
        e.cd = phase2 ? 2.0 : 3.0;
      } else if (mode === 2) {
        spawnSpark(e.pos.clone().setY(e.hitCenter.y), 0xffb04a, 24, 1.6, 0.6);
        const a = rand(0, TAU), r = rand(6, 10);
        e.pos.x = pl.pos.x + Math.cos(a) * r;
        e.pos.z = pl.pos.z + Math.sin(a) * r;
        spawnRing(e.pos.clone().setY(0.2), 0xffb04a, 2.4, 0.5);
        e.cd = phase2 ? 1.8 : 2.6;
      } else {
        for (let i = 0; i < 2; i++) {
          const a = rand(0, TAU), r = rand(4, 8);
          spawnEnemyAt(pick(['chimei', 'wangliang']), e.pos.x + Math.cos(a) * r, e.pos.z + Math.sin(a) * r);
        }
        if (PG.ui && PG.ui.subtitle) PG.ui.subtitle('混沌', '更多混沌……从山泽深处涌出来了！', 2600);
        e.cd = 4.0;
      }
    }
    if (dist < 2.6 && Math.random() < dt * 1.6) hurtPlayer(e.dmg, e.pos.clone());
  }

  function updateEnemy(e, dt, t) {
    const pl = G.player;
    if (!pl) return;
    const dx = pl.pos.x - e.pos.x, dz = pl.pos.z - e.pos.z;
    const dist = Math.hypot(dx, dz) || 1;
    const nx = dx / dist, nz = dz / dist;
    e.anim += dt;

    if (e.state === 'spawn') {
      e.spawnT += dt;
      const k = clamp(e.spawnT / 0.55, 0, 1);
      e.yOff = lerp(-1.6, 0, k * k * (3 - 2 * k));
      if (k >= 1) { e.state = 'active'; e.yOff = 0; }
    }
    if (e.state === 'dying') {
      e.dying -= dt;
      const k = clamp(1 - e.dying / 0.5, 0, 1);
      e.group.scale.multiplyScalar(1 + dt * 1.8);
      for (const m of e.mats) { m.transparent = true; m.opacity = (1 - k) * 0.9; }
      if (e.aura) e.aura.material.opacity = (1 - k) * 0.45;
      e.group.position.y += dt * 1.5;
      if (e.dying <= 0) {
        G.scene.remove(e.group);
        if (PG.util && PG.util.disposeTree) PG.util.disposeTree(e.group);
        if (e.aura) { if (e.aura.parent) e.aura.parent.remove(e.aura); e.aura.material.dispose(); e.aura = null; }
        const idx = G.enemies.indexOf(e);
        if (idx >= 0) G.enemies.splice(idx, 1);
      }
      return;
    }

    if (e.flash > 0) e.flash -= dt;
    updateEnemyGlow(e, t);

    e.slow = Math.max(0, e.slow - dt);
    const slowMul = e.slow > 0 ? 0.45 : 1;
    // 波次内速度爬升：普通模式轻微上浮（封顶 1.45）；无尽模式已由轮次倍率接管，不再叠加
    const waveRamp = isEndless() ? 1 : Math.min(1.45, 1 + (G.state.wave - 1) * 0.045);
    const spd = e.spd * slowMul * waveRamp;
    let mvx = 0, mvz = 0;
    const attackRange = 1.8 + e.radius;

    if (e.state === 'active') {
      switch (e.def.ai) {
        case 'melee':
        case 'heavy':
          if (dist > attackRange) { mvx = nx * spd; mvz = nz * spd; }
          else { e.cd -= dt; if (e.cd <= 0) { e.cd = e.cdMax; meleeAttack(e); } }
          break;
        case 'strafe': {
          const side = Math.sin(t * 1.7 + e.id) > 0 ? 1 : -1;
          if (dist > 7) { mvx = nx * spd; mvz = nz * spd; }
          else { mvx = -nz * spd * 0.85 * side + nx * spd * 0.25; mvz = nx * spd * 0.85 * side + nz * spd * 0.25; }
          e.cd -= dt;
          if (e.cd <= 0 && dist < 14) { e.cd = e.cdMax; rangedAttack(e, 1); }
          break;
        }
        case 'ranged':
          if (dist > e.range * 0.75) { mvx = nx * spd; mvz = nz * spd; }
          else if (dist < e.range * 0.4) { mvx = -nx * spd * 0.7; mvz = -nz * spd * 0.7; }
          e.cd -= dt;
          if (e.cd <= 0) { e.cd = e.cdMax; rangedAttack(e, 1); }
          break;
        case 'flyer': {
          e.pos.y = 1.5 + Math.sin(t * 2.2 + e.id) * 0.35;
          if (dist > 2.2) { const dive = dist < 9 ? 1.7 : 1; mvx = nx * spd * dive; mvz = nz * spd * dive; }
          else { e.cd -= dt; if (e.cd <= 0) { e.cd = e.cdMax; meleeAttack(e); } }
          break;
        }
        case 'float':
          e.pos.y = 1.3 + Math.sin(t * 1.8 + e.id) * 0.25;
          if (dist > 3) { mvx = nx * spd; mvz = nz * spd; }
          e.cd -= dt;
          if (e.cd <= 0 && dist < 16) { e.cd = e.cdMax; rangedAttack(e, 1); }
          break;
        case 'sing':
          if (dist > 2.0) { mvx = nx * spd; mvz = nz * spd; }
          else { e.cd -= dt; if (e.cd <= 0) { e.cd = e.cdMax; singAttack(e); } }
          break;
        case 'dash':
          e.dashCd = Math.max(0, e.dashCd - dt);
          if (e.dashT > 0) {
            e.dashT -= dt;
            mvx = e.dashDir.x * e.dashSpeed; mvz = e.dashDir.z * e.dashSpeed;
            if (dist < attackRange) { meleeAttack(e, 1.6); e.dashT = 0; }
          } else if (e.windT > 0) {
            // 冲刺前摇：脚下黄环 + 头顶 "!"，给玩家反应时间
            e.windT -= dt;
            e.alert = 1;
            if (e.windT <= 0) { e.dashT = 0.45; e.dashDir.set(nx, 0, nz); }
          } else {
            if (dist > 9) { mvx = nx * spd; mvz = nz * spd; }
            else { mvx = -nz * spd * 0.5; mvz = nx * spd * 0.5; }
            if (e.dashCd <= 0 && dist < 20) {
              e.dashCd = e.cdMax; e.windT = 0.38;
              spawnRing(e.pos.clone().setY(0.2), 0xffe066, 1.4, 0.38);
            }
          }
          break;
        case 'teleport':
          e.teleT -= dt;
          if (e.teleT <= 0 && dist > 6) {
            e.teleT = 3.2;
            spawnSpark(e.pos.clone().setY(e.hitCenter.y), 0xb46bff, 14, 1.2, 0.5);
            const a = rand(0, TAU), r = rand(8, 13);
            e.pos.x = pl.pos.x + Math.cos(a) * r;
            e.pos.z = pl.pos.z + Math.sin(a) * r;
            spawnSpark(e.pos.clone().setY(0.6), 0xb46bff, 14, 1.2, 0.5);
          }
          if (dist > 3) { mvx = nx * spd; mvz = nz * spd; }
          e.cd -= dt;
          if (e.cd <= 0 && dist < 18) { e.cd = e.cdMax; rangedAttack(e, 1.4); }
          break;
        case 'boss':
          updateBoss(e, dt, t, dist, nx, nz);
          break;
      }
    }

    e.pos.x += mvx * dt;
    e.pos.z += mvz * dt;

    if (dist < 1.0 + e.radius && e.def.ai !== 'boss') {
      e.pos.x -= nx * (1.0 + e.radius - dist) * 0.5;
      e.pos.z -= nz * (1.0 + e.radius - dist) * 0.5;
    }
    if (G.world) {
      const R = (G.world.radius || 60) - 1.2;
      const dl = Math.hypot(e.pos.x, e.pos.z);
      if (dl > R) { e.pos.x = (e.pos.x / dl) * R; e.pos.z = (e.pos.z / dl) * R; }
      const cols = G.world.colliders || [];
      for (let i = 0; i < cols.length; i++) {
        const c = cols[i];
        const sx = e.pos.x - c.x, sz = e.pos.z - c.z;
        const d2 = Math.hypot(sx, sz) || 1;
        const minD = c.r + e.radius * 0.8;
        if (d2 < minD) { e.pos.x = c.x + (sx / d2) * minD; e.pos.z = c.z + (sz / d2) * minD; }
      }
      for (const o of G.enemies) {
        if (o === e || !o.alive || o.state === 'spawn') continue;
        const ox = e.pos.x - o.pos.x, oz = e.pos.z - o.pos.z;
        const od = Math.hypot(ox, oz);
        const minD = (e.radius + o.radius) * 0.85;
        if (od > 0.001 && od < minD) {
          const push = (minD - od) * 0.5;
          e.pos.x += (ox / od) * push;
          e.pos.z += (oz / od) * push;
        }
      }
    }

    // 危险预警：即将攻击 / 正在蓄力
    e.alert = Math.max(0, e.alert - dt * 2.5);
    if (e.state === 'active' && (e.windT > 0 || (e.cd <= 0.4 && dist < 16))) e.alert = 1;
    if (e.aura) {
      const base = e.kind === 'boss' ? 4.2 : e.kind === 'elite' ? 2.2 : 1.15;
      const s = base * (0.94 + Math.sin(t * 3 + e.id) * 0.07) * (e.focus ? 1.14 : 1);
      e.aura.scale.set(s, s, 1);
      e.aura.position.set(e.pos.x, 0.06, e.pos.z);
      e.aura.material.opacity = Math.min(1, (e.focus ? 0.95 : 0.5) * (e.state === 'spawn' ? 0.35 : 1));
    }
    e.group.position.set(e.pos.x, e.pos.y + (e.yOff || 0), e.pos.z);
    const targetFace = Math.atan2(dx, dz);
    const cur = e.group.rotation.y;
    const diff = ((targetFace - cur + Math.PI * 3) % TAU) - Math.PI;
    e.group.rotation.y = cur + diff * Math.min(1, dt * 8);
    e.hitCenter.set(e.pos.x, e.pos.y + e.height * 0.5 + (e.yOff || 0), e.pos.z);
    if (e.model && e.model.update) { try { e.model.update(dt, t + e.anim); } catch (err) {} }
  }

  function hurtPlayer(dmg, fromPos) {
    const pl = G.player;
    if (G.god) return;
    if (!pl || pl.dead || pl.invuln > 0) return;
    if (pl.shieldT > 0) { spawnSpark(fromPos || pl.pos.clone().setY(1), 0x6fd8ff, 8, 1, 0.3); return; }
    pl.hp -= dmg;
    pl.hurtT = 0.35;
    pl.invuln = G.diff.invuln;
    pl.camShake = Math.min(0.35, 0.10 + dmg * 0.003);
    pl.outT = 0;
    if (PG.audio) PG.audio.sfx('hurt', { vol: 0.8 });
    if (PG.ui && PG.ui.hurtFlash) PG.ui.hurtFlash(Math.min(0.6, dmg / 30));
    if (PG.ui && PG.ui.damageFrom && fromPos) {
      const ang = Math.atan2(fromPos.x - pl.pos.x, fromPos.z - pl.pos.z);
      PG.ui.damageFrom(ang - (pl.yaw + Math.PI));
    }
    if (pl.hp <= 0) {
      // 悠然档：灵兽护主，把玩家拉回来一次
      if (G.diff.revive && !pl.reviveUsed) {
        pl.reviveUsed = true;
        pl.hp = Math.round(pl.hpMax * 0.5);
        pl.invuln = 3.0;
        pl.camShake = 0.5;
        spawnRing(new THREE.Vector3(pl.pos.x, 0.2, pl.pos.z), 0x9ef06b, 6, 1.0);
        spawnSpark(new THREE.Vector3(pl.pos.x, 1.1, pl.pos.z), 0x9ef06b, 40, 1.8, 0.9);
        if (PG.audio) PG.audio.sfx('levelup', { vol: 0.9 });
        if (PG.ui) {
          if (PG.ui.banner) PG.ui.banner('灵兽护主', '你被灵兽拉了回来 · 体力恢复一半', 2200);
          if (PG.ui.toast) PG.ui.toast('灵兽护主！接下来小心一点', 2000);
        }
        return;
      }
      pl.hp = 0;
      pl.dead = true;
      G.state.mode = 'dead';
      // 无尽：死亡即结算，并刷新最佳纪录
      if (isEndless()) {
        G.state.newBest = saveBest();
        G.state.bestWave = G.best.wave;
        G.state.bestScore = G.best.score;
      }
      if (PG.audio) { PG.audio.music('lose'); PG.audio.sfx('lose', { vol: 1 }); }
      if (G.onEnd) G.onEnd('dead');
    }
  }

  // ============================ 玩家更新 ============================
  function startReload() {
    const pl = G.player;
    if (pl.reloading || pl.ammo >= G.char.gun.ammoMax) return;
    pl.reloading = true;
    pl.reloadT = G.char.gun.reload * (G.gift ? G.gift.reload : 1);
    pl.dryT = 0;
    if (PG.audio) PG.audio.sfx('reload', { vol: 0.5 });
  }

  // 空仓：一声干脆的"咔"，并把自动装填推迟一小会儿，让玩家听得见打空了
  function dryFire() {
    const pl = G.player;
    if (pl.dryCd > 0) return;
    pl.dryCd = 0.16;
    pl.fireCd = Math.max(pl.fireCd, 0.1);
    // 只在还没排上装填时挂计时，否则连点会不停把倒计时顶回去（会永久卡在空仓）
    if (pl.dryT <= 0 && !pl.reloading) pl.dryT = FEEL.dryDelay;
    if (PG.audio) PG.audio.sfx('empty', { vol: 0.45 });
  }

  function fireWeapon() {
    const pl = G.player;
    const gun = G.char.gun;
    if (pl.ammo <= 0) { dryFire(); return; }
    pl.fireCd = gun.rate;
    pl.bloom = Math.min(1, pl.bloom + (gun.pellets > 1 ? 0.3 : 0.12));
    // 后坐：每发一个明显的"顶"，由 updatePlayer 里的弹簧缓慢回正
    const kick = (FEEL.kick[G.char.id] || 0.03) * rand(0.9, 1.12);
    pl.recoil = Math.min(1.8, pl.recoil + 1);
    pl.recoilVis += kick;
    pl.recoilDir = -pl.recoilDir;
    pl.recoilSide += (FEEL.kickSide[G.char.id] || 0.01) * pl.recoilDir * rand(0.8, 1.2);
    pl.camShake = Math.min(0.35, pl.camShake + FEEL.shakeShot);
    // 连发音量递增：越打越"实"，停火后回落
    pl.shotStreakT = 0.34;
    pl.shotStreak = Math.min(FEEL.volMax, pl.shotStreak + FEEL.volStep);
    pl.shots++;
    if (PG.audio) PG.audio.sfx(pl.bloom > 0.5 ? 'shot_alt' : 'shot', { vol: 0.52 + pl.shotStreak, rate: rand(0.94, 1.06), weapon: G.char.type });

    let dmgMul = 1;
    let forcedCrit = false;
    if (G.char.id === 't_tide') {
      pl.tideCount = (pl.tideCount + 1) % 5;
      if (pl.tideCount === 0) { dmgMul = 2; pl.hp = Math.min(pl.hpMax, pl.hp + 2); }
    }
    if (G.char.id === 't_bolt' && pl.charge >= 5) { forcedCrit = true; dmgMul = gun.crit; pl.charge = 0; }
    if (Math.random() < 0.06) dmgMul += 0.6;

    const origin = new THREE.Vector3();
    G.camera.getWorldPosition(origin);
    const dir = new THREE.Vector3();
    G.camera.getWorldDirection(dir);
    // 瞄准辅助：射线往准星附近的目标轻拉一点（难度可调，挑战档为 0 = 关闭）
    if (G.diff.aimAssist > 0) aimAssistDir(origin, dir);

    const count = gun.pellets || 1;
    for (let i = 0; i < count; i++) {
      const d = dir.clone();
      const spread = gun.spread * (1 + pl.bloom * 1.15);
      const a = rand(0, TAU), r = Math.sqrt(Math.random()) * spread;
      const right = new THREE.Vector3().crossVectors(d, new THREE.Vector3(0, 1, 0)).normalize();
      const up = new THREE.Vector3().crossVectors(right, d).normalize();
      d.addScaledVector(right, Math.cos(a) * r).addScaledVector(up, Math.sin(a) * r).normalize();
      const start = origin.clone().addScaledVector(d, 0.55);
      start.y -= 0.06;
      fireProjectile(start, d, gun, dmgMul, false);
    }
    if (G.view) {
      // 枪口焰：每次随机旋转/缩放，连发时不会是一团稳定的光斑
      G.view.flash.material.opacity = 1;
      const fs = rand(0.45, 0.85);
      G.view.flash.scale.set(fs, fs, 1);
      G.view.flash.material.rotation = rand(0, TAU);
      G.view.ringFx.material.opacity = 0.95;
      G.view.ringFx.scale.setScalar(rand(0.38, 0.56));
      if (G.view.buddy) G.view.buddy.userData.kick = 1;
    }
    pl.flashT = FEEL.flashTime;
    pl.ammo--;
    // 打空：先留出空仓反馈窗口，再自动装填（updatePlayer 里计时）
    if (pl.ammo <= 0 && !pl.reloading) pl.dryT = FEEL.dryDelay;
    if (PG.ui && PG.ui.setAmmoWarn) PG.ui.setAmmoWarn(pl.ammo <= Math.ceil(gun.ammoMax * 0.25));
  }

  function doUlt() {
    const pl = G.player;
    pl.ultCd = pl.ultMax;
    const id = G.char.id;
    if (PG.audio) PG.audio.sfx('levelup', { vol: 0.8 });
    if (PG.ui && PG.ui.subtitle) PG.ui.subtitle(G.char.partnerCn, { t_bolt: '天雷引！', t_leaf: '万物生！', t_ember: '焚天业火！', t_tide: '玄冥水盾！' }[id], 1800);
    if (id === 't_bolt') {
      const targets = G.enemies.filter((e) => e.alive).sort((a, b) => a.pos.distanceTo(pl.pos) - b.pos.distanceTo(pl.pos)).slice(0, 6);
      const from = new THREE.Vector3(pl.pos.x, 1.2, pl.pos.z);
      for (const e of targets) {
        const to = e.hitCenter.clone();
        spawnBeamFX(from, to, 0xffe66b, 0.2);
        damageEnemy(e, 55, to, 'crit');
        spawnSpark(to, 0xffe66b, 12, 1.4, 0.45);
        from.set(to.x, to.y, to.z);
      }
      pl.charge = 5;
    } else if (id === 't_leaf') {
      pl.hp = Math.min(pl.hpMax, pl.hp + 35);
      for (const e of G.enemies) if (e.alive && e.pos.distanceTo(pl.pos) < 9) { e.slow = 1.6; damageEnemy(e, 30, e.hitCenter.clone(), 'hit'); }
      spawnRing(new THREE.Vector3(pl.pos.x, 0.2, pl.pos.z), 0x9ef06b, 5, 0.8);
      spawnSpark(new THREE.Vector3(pl.pos.x, 1, pl.pos.z), 0x9ef06b, 30, 1.6, 0.7);
    } else if (id === 't_ember') {
      for (const e of G.enemies) if (e.alive && e.pos.distanceTo(pl.pos) < 8) damageEnemy(e, 70, e.hitCenter.clone(), 'crit');
      spawnRing(new THREE.Vector3(pl.pos.x, 0.2, pl.pos.z), 0xff7a3c, 7, 0.9);
      spawnSpark(new THREE.Vector3(pl.pos.x, 0.8, pl.pos.z), 0xff7a3c, 40, 2.0, 0.8);
      pl.emberT = 3.0;
      pl.camShake = 0.6;
    } else {
      pl.shieldT = 3.0;
      for (const e of G.enemies) {
        if (e.alive && e.pos.distanceTo(pl.pos) < 7) {
          const a = Math.atan2(e.pos.z - pl.pos.z, e.pos.x - pl.pos.x);
          e.pos.x += Math.cos(a) * 3; e.pos.z += Math.sin(a) * 3;
          damageEnemy(e, 25, e.hitCenter.clone(), 'hit');
        }
      }
      spawnRing(new THREE.Vector3(pl.pos.x, 0.3, pl.pos.z), 0x6fd8ff, 6, 0.8);
    }
  }

  function addCombo(n) {
    G.state.combo += n;
    G.state.comboMax = Math.max(G.state.comboMax, G.state.combo);
    G.state.comboT = 3.0;
    if (G.state.combo > 0 && G.state.combo % 10 === 0 && PG.audio) PG.audio.sfx('combo', { vol: 0.5 });
  }

  // 准星附近的软吸附（不改命中判定本身，只把射线方向拉向目标）
  function aimAssistDir(origin, dir) {
    const maxAng = G.diff.aimAssist * Math.PI / 180;
    let best = null, bestAng = maxAng;
    for (const e of G.enemies) {
      if (!e.alive || e.state === 'dying') continue;
      const to = e.hitCenter.clone().sub(origin);
      const d = to.length();
      if (d > 60 || d < 0.5) continue;
      to.multiplyScalar(1 / d);
      const ang = dir.angleTo(to);
      if (ang < bestAng) { bestAng = ang; best = to; }
    }
    if (!best) return false;
    const k = 0.55 + 0.35 * (1 - bestAng / maxAng);
    dir.lerp(best, k).normalize();
    return true;
  }

  // 灵兽自动协助：一道绿色灵光 + 低额伤害，给小朋友一个"伙伴在帮忙"的反馈
  function spiritHelp() {
    const pl = G.player;
    if (!pl || pl.dead) return;
    let best = null, bd = 20;
    for (const e of G.enemies) {
      if (!e.alive || e.state === 'spawn' || e.state === 'dying') continue;
      const d = e.pos.distanceTo(pl.pos);
      if (d < bd) { bd = d; best = e; }
    }
    if (!best) { pl.helpCd = 1.0; return; }
    const from = new THREE.Vector3(pl.pos.x - 0.6, pl.pos.y + 1.2, pl.pos.z - 0.6);
    spawnBeamFX(from, best.hitCenter.clone(), 0x8ed36a, 0.22);
    damageEnemy(best, 10, best.hitCenter.clone(), 'hit');
    spawnSpark(best.hitCenter.clone(), 0x8ed36a, 6, 0.9, 0.3);
    pl.helpCd = 4.0;
  }

  function updatePlayer(dt, input) {
    const pl = G.player;
    if (!pl || pl.dead) return;
    pl.invuln = Math.max(0, pl.invuln - dt);
    pl.dashCd = Math.max(0, pl.dashCd - dt);
    pl.ultCd = Math.max(0, pl.ultCd - dt);
    pl.emberT = Math.max(0, pl.emberT - dt);
    pl.shieldT = Math.max(0, pl.shieldT - dt);
    pl.slowT = Math.max(0, pl.slowT - dt);
    pl.hurtT = Math.max(0, pl.hurtT - dt);
    pl.fireCd = Math.max(0, pl.fireCd - dt);
    pl.outT += dt;

    if (G.char.id === 't_leaf' && pl.outT > 4 && pl.hp < pl.hpMax) pl.hp = Math.min(pl.hpMax, pl.hp + 4 * dt);

    const look = 0.0030 * (G.sens || 1);
    pl.yaw -= (input.dx || 0) * look;
    pl.pitch -= (input.dy || 0) * look;
    pl.pitch = clamp(pl.pitch, -1.35, 1.35);

    let mx = input.mx || 0, mz = input.mz || 0;
    const ml = Math.hypot(mx, mz);
    if (ml > 1) { mx /= ml; mz /= ml; }
    const sin = Math.sin(pl.yaw), cos = Math.cos(pl.yaw);
    const wx = -sin * mz + cos * mx;
    const wz = -cos * mz - sin * mx;
    const slowMul = pl.slowT > 0 ? 0.55 : 1;
    const spd = pl.speed * slowMul;
    const accel = pl.onGround ? 14 : 6;
    pl.vel.x = lerp(pl.vel.x, wx * spd, clamp(accel * dt, 0, 1));
    pl.vel.z = lerp(pl.vel.z, wz * spd, clamp(accel * dt, 0, 1));

    if (input.dash && pl.dashCd <= 0) {
      pl.dashCd = 1.0;
      pl.dashT = 0.2;
      pl.invuln = Math.max(pl.invuln, 0.32);
      const dl = Math.hypot(wx, wz);
      pl.dashDir.set(dl > 0.01 ? wx / dl : -sin, 0, dl > 0.01 ? wz / dl : -cos);
      if (PG.audio) PG.audio.sfx('dash', { vol: 0.6 });
      spawnRing(new THREE.Vector3(pl.pos.x, 0.2, pl.pos.z), G.char.gun.projColor, 1.3, 0.3);
    }
    if (pl.dashT > 0) {
      pl.dashT -= dt;
      pl.vel.x = pl.dashDir.x * 17;
      pl.vel.z = pl.dashDir.z * 17;
    }

    if (input.jump && pl.onGround) {
      pl.vy = 6.4;
      pl.onGround = false;
      if (PG.audio) PG.audio.sfx('jump', { vol: 0.4 });
    }
    pl.vy -= 19 * dt;
    pl.pos.x += pl.vel.x * dt;
    pl.pos.z += pl.vel.z * dt;
    pl.pos.y += pl.vy * dt;
    if (pl.pos.y <= 0) { pl.pos.y = 0; pl.vy = 0; pl.onGround = true; }

    if (G.world) {
      const R = (G.world.radius || 60) - 1.0;
      const dl = Math.hypot(pl.pos.x, pl.pos.z);
      if (dl > R) { pl.pos.x = (pl.pos.x / dl) * R; pl.pos.z = (pl.pos.z / dl) * R; pl.vel.x *= 0.3; pl.vel.z *= 0.3; }
      const cols = G.world.colliders || [];
      for (const c of cols) {
        const sx = pl.pos.x - c.x, sz = pl.pos.z - c.z;
        const d = Math.hypot(sx, sz) || 1;
        const minD = c.r + 0.42;
        if (d < minD) { pl.pos.x = c.x + (sx / d) * minD; pl.pos.z = c.z + (sz / d) * minD; }
      }
    }

    // 悠然档：灵兽每 4 秒自动帮你打一下最近的妖物
    if (G.diff.autoHelp) {
      pl.helpCd = Math.max(0, pl.helpCd - dt);
      if (pl.helpCd <= 0 && !pl.reloading) spiritHelp();
    }

    if (pl.reloading) {
      pl.reloadT -= dt;
      if (pl.reloadT <= 0) {
        pl.reloading = false;
        pl.ammo = G.char.gun.ammoMax;
        if (PG.audio) PG.audio.sfx('reload', { vol: 0.5, rate: 1.3 });
        // 上膛完成的一下"卡榫"轻响
        if (PG.audio) PG.audio.sfx('ui_click', { vol: 0.32, rate: 0.72 });
      }
    } else if (input.reload) {
      startReload();
    }
    if (input.fire && !pl.reloading && pl.fireCd <= 0) fireWeapon();
    if (input.ult && pl.ultCd <= 0) doUlt();

    // 后坐弹簧：视觉上抬与左右摆动各自独立回正（半隐式欧拉，dt 已钳在 0.05 以内）
    const kS = FEEL.springK, cS = FEEL.springC;
    pl.recoilVel += (-kS * pl.recoilVis - cS * pl.recoilVel) * dt;
    pl.recoilVis += pl.recoilVel * dt;
    pl.recoilSideVel += (-kS * pl.recoilSide - cS * pl.recoilSideVel) * dt;
    pl.recoilSide += pl.recoilSideVel * dt;
    pl.recoil = Math.max(0, pl.recoil - dt * FEEL.recoilDecay);
    pl.bloom = Math.max(0, pl.bloom - dt * 1.6);
    pl.camShake = Math.max(0, pl.camShake - dt * 1.8);
    pl.flashT = Math.max(0, pl.flashT - dt);
    pl.dryCd = Math.max(0, pl.dryCd - dt);
    // 连发音量回落
    if (pl.shotStreakT > 0) pl.shotStreakT -= dt;
    else if (pl.shotStreak > 0) pl.shotStreak = Math.max(0, pl.shotStreak - dt * FEEL.volRelax);
    // 空仓后延迟自动装填（外加一道兜底：任何情况下空仓都不能永久卡住）
    if (pl.dryT > 0) pl.dryT -= dt;
    if (pl.ammo <= 0 && !pl.reloading && pl.dryT <= 0) startReload();
    pl.strafeLean = lerp(pl.strafeLean, mx * 0.045, clamp(dt * 7, 0, 1));
    const moving = Math.hypot(pl.vel.x, pl.vel.z) > 0.5 && pl.onGround;
    pl.bobT += dt * (moving ? 9.5 : 3.2);
    pl.bobAmt = lerp(pl.bobAmt, moving ? 0.032 : 0, clamp(dt * 6, 0, 1));
  }

  // ============================ 镜头 ============================
  function applyCamera(dt) {
    const pl = G.player;
    const cam = G.camera;
    if (!pl) return;
    const bob = Math.sin(pl.bobT) * (pl.bobAmt || 0);
    const bobX = Math.cos(pl.bobT * 0.5) * (pl.bobAmt || 0) * 0.6;
    let shakeX = 0, shakeY = 0;
    if (pl.camShake > 0.001) { shakeX = rand(-1, 1) * pl.camShake * 0.12; shakeY = rand(-1, 1) * pl.camShake * 0.12; }
    cam.position.set(pl.pos.x + bobX + shakeX, pl.pos.y + pl.eye + bob + shakeY, pl.pos.z);
    cam.position.y += Math.sin(nowS() * 1.6) * 0.006;
    const recoilPitch = pl.recoilVis + (pl.reloading ? -0.06 : 0);
    const hurtRoll = pl.hurtT > 0 ? Math.sin(pl.hurtT * 40) * pl.hurtT * 0.35 : 0;
    cam.rotation.set(pl.pitch + recoilPitch, pl.yaw + pl.recoilSide, pl.strafeLean + hurtRoll);
    const targetFov = 78 + pl.bloom * 2 + pl.recoil * 2.2 + (pl.dashT > 0 ? 6 : 0);
    cam.fov = lerp(cam.fov, targetFov, clamp(dt * 8, 0, 1));
    cam.updateProjectionMatrix();
  }

  // ============================ 波次 ============================
  // ---- 无尽模式：轮次与数值曲线 ----
  const isEndless = () => G.playMode === 'endless';
  const roundOf = (waveIdx) => Math.floor(Math.max(0, waveIdx) / ENDLESS.wavesPerRound) + 1;

  // 第 r 轮相对第 1 轮的倍率（r=1 恒为 1，越往后越难，全部封顶）
  function endlessMul(r) {
    const n = Math.max(0, (r || 1) - 1);
    const cap = ENDLESS.cap;
    return {
      hp: Math.min(cap.hp, 1 + ENDLESS.hp * n),
      dmg: Math.min(cap.dmg, 1 + ENDLESS.dmg * n),
      spd: Math.min(cap.spd, 1 + ENDLESS.spd * n),
      cd: Math.max(cap.cd, 1 - ENDLESS.cd * n),
      drip: Math.max(cap.drip, 1 - ENDLESS.drip * n),
      score: Math.min(cap.score, 1 + ENDLESS.score * n),
    };
  }

  // 按波次生成阵容：普通模式沿用 WAVES；无尽模式复用 8 波模板 + 轮次加量 + 高阶妖物混入
  function buildWave(idx) {
    const base = WAVES[idx % WAVE_TOTAL];
    if (!isEndless()) return base;
    const r = roundOf(idx);
    // BOSS 波：普通模式保留原样（队列里 1 只 + beginWave 显式 1 只）；无尽模式只留显式那只，
    // 否则一轮会刷两只混沌、拿两份馈赠，难度曲线全乱
    const list = base.list
      .filter((pair) => !(base.boss && pair[0] === 'hundun'))
      .map((pair) => [pair[0], pair[1]]);
    if (!base.boss) {
      const add = Math.min(ENDLESS.maxAdd, r - 1);
      for (let i = 0; i < add; i++) {
        const tier = ENDLESS.pool[Math.min(ENDLESS.pool.length - 1, Math.floor(r / 2))];
        list.push([pick(tier), 1]);
      }
    } else if (r > 1) {
      // BOSS 波：给混沌配几个随从，别让玩家站着白打
      const n = Math.min(4, r - 1);
      for (let i = 0; i < n; i++) list.push([pick(ENDLESS.pool[Math.min(ENDLESS.pool.length - 1, Math.floor(r / 2))]), 1]);
    }
    return {
      name: base.name, tip: base.tip, boss: !!base.boss, list,
      round: r, tier: isEndless() ? endlessMul(r) : null,
    };
  }

  function startWaves() {
    G.focus = null;
    G.waves = { index: -1, queue: [], spawnT: 0, drip: 0.6, between: 2.0, cleared: false, totalSpawned: 0 };
  }

  function beginWave(idx) {
    // 防御：普通模式索引越界直接进入胜利结算；无尽模式永远不会越界（波次无限）
    if (!isEndless() && !WAVES[idx]) {
      winGame();
      return;
    }
    const w = buildWave(idx);
    G.waves.index = idx;
    G.waves.waveDef = w;
    G.round = w.round || roundOf(idx);
    G.state.wave = isEndless() ? idx + 1 : Math.min(idx + 1, WAVE_TOTAL);
    G.state.round = isEndless() ? G.round : 0;
    G.state.waveTotal = isEndless() ? 0 : WAVE_TOTAL;
    G.waves.queue = [];
    for (const pair of w.list) for (let i = 0; i < pair[1]; i++) G.waves.queue.push(pair[0]);
    G.waves.drip = (w.boss ? 0.5 : 0.55) * (w.tier ? w.tier.drip : 1);
    G.waves.spawnT = 1.1;
    G.waves.cleared = false;
    G.waves.totalSpawned = 0;
    G.state.boss = null;
    if (PG.audio) PG.audio.music(w.boss ? 'boss' : 'battle');
    if (PG.ui) {
      const waveLabel = isEndless()
        ? '第 ' + (idx + 1) + ' 波 · 第 ' + G.round + ' 轮'
        : '第 ' + (idx + 1) + ' 波';
      const title = w.boss ? (isEndless() ? '混沌再临' + ' · 第 ' + G.round + ' 轮' : '最终波 · ' + w.name) : waveLabel + ' · ' + w.name;
      if (PG.ui.banner) PG.ui.banner(title, w.boss ? '直面混沌' : '剩余妖物 ' + G.waves.queue.length, 2600);
      if (PG.ui.subtitle) PG.ui.subtitle(w.boss ? '混沌' : G.char.partnerCn, w.tip, 4200);
      if (PG.ui.setObjectives) PG.ui.setObjectives([
        { text: isEndless() ? '清剿第 ' + (idx + 1) + ' 波妖物' : '清剿第 ' + (idx + 1) + ' 波妖物', done: false },
        { text: w.boss ? '击败混沌' : '守住山海祭坛', done: false },
        { text: isEndless() ? '一直坚守下去（第 ' + G.round + ' 轮）' : '击退全部 ' + WAVE_TOTAL + ' 波', done: false },
      ]);
    }
    if (PG.audio) PG.audio.sfx('wave', { vol: 0.8 });
    if (w.boss) {
      const pl = G.player;
      if (pl) {
        pl.hp = pl.hpMax;
        pl.ammo = G.char.gun.ammoMax;
        pl.reloading = false;
        if (PG.ui && PG.ui.toast) PG.ui.toast('山灵馈赠：体力与能量已充满', 2400);
      }
      const mul = w.tier ? w.tier.hp : 1;
      const bossHp = Math.round(ENEMIES.hundun.hp * G.diff.bossHp * mul);
      spawnEnemyAt('hundun', 0, -24);
      G.state.boss = { name: isEndless() ? '混沌 · 第 ' + G.round + ' 轮' : '混沌', hp: bossHp, hpMax: bossHp };
      // 注：G.round 与 roundOf(G.waves.index) 在本波内恒等，HUD 两条路径显示一致
    }
  }

  function spawnEnemyAt(id, x, z, opt) {
    const e = makeEnemy(id, x, z, opt);
    if (e.kind === 'boss') {
      G.state.boss = { name: '混沌', hp: e.hp, hpMax: e.hpMax };
      e.bossRef = true;
    }
    return e;
  }

  // 刷怪预警：先出现地面涟漪，0.8 秒后妖物才钻出来，避免"凭空冒出来"
  function queueSpawn(id, x, z) {
    const ring = new THREE.Sprite(new THREE.SpriteMaterial({
      map: ringTexture('#b46bff'), color: 0xffffff, transparent: true, opacity: 0.85,
      blending: THREE.AdditiveBlending, depthWrite: false, fog: false,
    }));
    ring.position.set(x, 0.12, z);
    ring.scale.setScalar(1.0);
    G.scene.add(ring);
    G.pending.push({ id, x, z, t: 0.8, dur: 0.8, ring });
  }

  function updatePending(dt) {
    for (let i = G.pending.length - 1; i >= 0; i--) {
      const p = G.pending[i];
      p.t -= dt;
      const k = clamp(1 - Math.max(0, p.t) / p.dur, 0, 1);
      p.ring.scale.setScalar(1.0 + k * 1.4);
      p.ring.material.opacity = 0.14 + (1 - k) * 0.5;
      if (p.t <= 0) {
        if (p.ring.parent) p.ring.parent.remove(p.ring);
        p.ring.material.dispose();
        G.pending.splice(i, 1);
        spawnEnemyAt(p.id, p.x, p.z);
      }
    }
  }

  function aliveCount() {
    let n = G.pending.length;
    for (const e of G.enemies) if (e.alive && e.state !== 'dying') n++;
    return n;
  }

  function updateWaves(dt) {
    const w = G.waves;
    if (!w) return;
    const alive = aliveCount();

    // 开场倒计时：进入第 1 波
    if (w.index < 0) {
      if (w.between > 0) {
        w.between -= dt;
        if (w.between <= 0) beginWave(0);
      }
      return;
    }

    // 滴灌式刷怪
    if (w.queue.length > 0) {
      w.spawnT -= dt;
      const maxAlive = isEndless()
        ? Math.min(ENDLESS.maxAliveCap, G.diff.maxAlive + Math.min(4, G.round - 1))
        : Math.min(G.diff.maxAlive, 4 + Math.ceil(w.index * 1.1));
      if (w.spawnT <= 0 && alive < maxAlive) {
        const id = w.queue.pop();
        // 从玩家正前方扇区刷怪：悠然 180° / 标准 240° / 挑战 360°
        const fwd = Math.atan2(-Math.cos(G.player.yaw), -Math.sin(G.player.yaw));
        const arc = G.diff.spawnArc;
        const ang = fwd + rand(-arc / 2, arc / 2);
        const near = rand(G.diff.spawnNear[0], G.diff.spawnNear[1]) - Math.min(4, w.index * 0.8);
        const px = G.player.pos.x + Math.cos(ang) * near;
        const pz = G.player.pos.z + Math.sin(ang) * near;
        const R = (G.world ? G.world.radius : 60) - 3;
        const dl = Math.hypot(px, pz) || 1;
        const sx = dl > R ? (px / dl) * R : px;
        const sz = dl > R ? (pz / dl) * R : pz;
        queueSpawn(id, sx, sz);
        w.spawnT = w.drip * (id === 'hundun' ? 1 : rand(0.75, 1.25));
        w.totalSpawned++;
      }
      return;
    }

    // 本波清空
    if (!w.cleared && alive === 0) {
      w.cleared = true;
      // 普通模式最后一波由 winGame 接管；无尽模式永远继续下一波
      if (!isEndless() && w.index >= WAVES.length - 1) return;
      if (G.state.boss) return;
      const pl = G.player;
      const heal = G.diff.waveHeal;
      if (heal > 0) pl.hp = Math.min(pl.hpMax, pl.hp + pl.hpMax * heal);
      pl.ammo = G.char.gun.ammoMax;
      pl.reloading = false;
      if (PG.audio) PG.audio.sfx('heal', { vol: 0.7 });
      if (PG.ui) {
        if (PG.ui.banner) PG.ui.banner('第 ' + (w.index + 1) + ' 波 · 清除', heal > 0 ? '体力与能量已补充' : '没有补给，靠你自己了', 2000);
        if (PG.ui.toast && heal > 0) PG.ui.toast('体力已恢复，能量充满！', 1800);
      }
      w.between = 4.0;
      return;
    }

    // 波间休整 → 下一波
    if (w.cleared) {
      w.between -= dt;
      if (w.between <= 0) beginWave(w.index + 1);
    }
  }

  // ============================ 准星聚焦 / 目标提示 ============================
  const _fv = new THREE.Vector3(), _tv = new THREE.Vector3(), _cv = new THREE.Vector3();
  let focusT = 0;
  function updateFocus(dt) {
    focusT += dt;
    if (focusT < 1 / 20) return;
    focusT = 0;
    const cam = G.camera;
    if (!cam) return;
    cam.getWorldPosition(_fv);
    cam.getWorldDirection(_cv);
    let best = null, bestAng = 0.12; // 约 7°：准星附近才算"锁定"
    for (const e of G.enemies) {
      if (!e.alive || e.state === 'dying') continue;
      _tv.copy(e.hitCenter).sub(_fv);
      const d = _tv.length();
      if (d > 55 || d < 0.4) continue;
      _tv.multiplyScalar(1 / d);
      const ang = _cv.angleTo(_tv);
      if (ang < bestAng) { bestAng = ang; best = e; }
    }
    if (G.focus && G.focus !== best) G.focus.focus = false;
    G.focus = best;
    if (best) best.focus = true;
  }

  // 头顶血条数据：受伤 / 被锁定 / 悠然档近距离时显示
  function collectBars() {
    const cam = G.camera, w = window.innerWidth, h = window.innerHeight;
    if (!cam || !G.player) return [];
    const out = [];
    for (const e of G.enemies) {
      if (!e.alive || e.state === 'spawn' || e.state === 'dying') continue;
      const damaged = e.hp < e.hpMax - 0.01;
      const near = G.diff.id === 'easy' && e.pos.distanceTo(G.player.pos) < 26;
      if (!damaged && !e.focus && !near && e.alert <= 0) continue;
      const p = PG.util.project(new THREE.Vector3(e.pos.x, e.pos.y + e.height + 0.35, e.pos.z), cam, w, h);
      if (!p || p.x < -60 || p.x > w + 60 || p.y < -60 || p.y > h + 60) continue;
      out.push({ x: p.x, y: p.y, ratio: clamp(e.hp / e.hpMax, 0, 1), kind: e.kind, focus: !!e.focus, alert: e.alert > 0 });
    }
    out.sort((a, b) => (a.focus ? 0 : 1) - (b.focus ? 0 : 1));
    return out.slice(0, 8);
  }

  // 屏幕外指示：告诉玩家"敌人在哪个方向、多远"
  function collectEdges() {
    const cam = G.camera, w = window.innerWidth, h = window.innerHeight;
    if (!cam || !G.player) return [];
    const out = [];
    const rightX = Math.cos(G.player.yaw), rightZ = -Math.sin(G.player.yaw);
    const fwdX = -Math.sin(G.player.yaw), fwdZ = -Math.cos(G.player.yaw);
    for (const e of G.enemies) {
      if (!e.alive || e.state === 'dying') continue;
      const dx = e.pos.x - G.player.pos.x, dz = e.pos.z - G.player.pos.z;
      const dist = Math.hypot(dx, dz);
      if (dist < 5 || dist > 50) continue;
      const p = PG.util.project(new THREE.Vector3(e.pos.x, e.pos.y + e.height * 0.5, e.pos.z), cam, w, h);
      if (p && p.x > 40 && p.x < w - 40 && p.y > 40 && p.y < h - 40) continue;
      const th = Math.atan2(dx * rightX + dz * rightZ, dx * fwdX + dz * fwdZ);
      out.push({ angle: th, dist, kind: e.kind, alert: e.alert > 0 });
    }
    out.sort((a, b) => a.dist - b.dist);
    return out.slice(0, 6);
  }

  // ============================ HUD ============================
  let hudT = 0;
  function pushHud(dt) {
    hudT += dt;
    if (hudT < 1 / 30) return;
    hudT = 0;
    const pl = G.player;
    if (!pl || !PG.ui || !PG.ui.hud) return;
    if (G.state.boss) {
      const bossE = G.enemies.find((e) => e.kind === 'boss' && e.alive);
      if (bossE) { G.state.boss.hp = bossE.hp; G.state.boss.hpMax = bossE.hpMax; }
    }
    PG.ui.hud({
      hp: Math.ceil(pl.hp), hpMax: pl.hpMax,
      wave: isEndless() ? Math.max(1, G.state.wave) : Math.max(1, Math.min(WAVE_TOTAL, G.state.wave)),
      waveTotal: isEndless() ? 0 : WAVE_TOTAL,
      mode: G.playMode, round: isEndless() ? roundOf(G.waves ? G.waves.index : 0) : 0, gift: G.giftLv,
      enemiesLeft: aliveCount() + (G.waves ? G.waves.queue.length : 0),
      score: G.state.score, combo: G.state.combo, comboMax: G.state.comboMax,
      ammo: pl.ammo, ammoMax: G.char.gun.ammoMax, reserve: 0,
      weaponName: G.char.weaponShort, weaponColor: G.char.color,
      reloading: pl.reloading, reloadT: pl.reloading ? 1 - pl.reloadT / G.char.gun.reload : 1,
      dashCd: pl.dashCd, dashMax: 1.0,
      ultCd: pl.ultCd, ultMax: pl.ultMax,
      boss: G.state.boss ? { name: G.state.boss.name, hp: Math.max(0, G.state.boss.hp), hpMax: G.state.boss.hpMax } : null,
      charge: G.char.id === 't_bolt' ? pl.charge / 5 : (G.char.id === 't_tide' ? pl.tideCount / 5 : 0),
      time: G.state.time,
      diff: { id: G.diff.id, cn: G.diff.cn, color: G.diff.color },
    });
    if (PG.ui.enemyBars) PG.ui.enemyBars(collectBars());
    if (PG.ui.edgeMarkers) PG.ui.edgeMarkers(collectEdges());
  }

  // ============================ 生命周期 ============================
  function clearSession() {
    for (let i = G.projectiles.length - 1; i >= 0; i--) killProj(G.projectiles[i], i, G.projectiles);
    for (let i = G.eprojectiles.length - 1; i >= 0; i--) killProj(G.eprojectiles[i], i, G.eprojectiles);
    for (const e of G.enemies) {
      if (e.aura) { if (e.aura.parent) e.aura.parent.remove(e.aura); e.aura.material.dispose(); e.aura = null; }
      if (e.group.parent) e.group.parent.remove(e.group);
      if (PG.util && PG.util.disposeTree) PG.util.disposeTree(e.group);
    }
    for (const p of G.pending) {
      if (p.ring.parent) p.ring.parent.remove(p.ring);
      p.ring.material.dispose();
    }
    G.pending.length = 0;
    G.focus = null;
    for (const f of G.fx) {
      if (f.obj.parent) f.obj.parent.remove(f.obj);
      if (f.obj.geometry) f.obj.geometry.dispose();
      if (f.obj.material) f.obj.material.dispose();
    }
    G.projectiles.length = 0;
    G.eprojectiles.length = 0;
    G.enemies.length = 0;
    G.fx.length = 0;
    if (G.view && G.view.root.parent) G.view.root.parent.remove(G.view.root);
    if (G.view && PG.util && PG.util.disposeTree) PG.util.disposeTree(G.view.root);
    G.view = null;
    G.waves = null;
    G.state.boss = null;
  }

  function init(engine) {
    G.scene = engine.scene;
    G.camera = engine.camera;
    G.renderer = engine.renderer;
    G.world = engine.world;
    G.vmScene = engine.vmScene || null;
    G.vmCamera = engine.vmCamera || null;
    G.state.mode = 'idle';
    return G;
  }

  function start(charId) {
    const char = CHARS.find((c) => c.id === charId) || CHARS[0];
    clearSession();
    G.char = char;
    G.state.mode = 'playing';
    G.state.wave = 0;
    G.state.score = 0;
    G.state.combo = 0;
    G.state.comboMax = 0;
    G.state.comboT = 0;
    G.state.time = 0;
    G.state.boss = null;
    G.state.newBest = false;
    // 模式相关的每局状态
    G.round = 1;
    G.state.round = 0;
    G.state.waveTotal = isEndless() ? 0 : WAVE_TOTAL;
    G.giftLv = 0;
    G.gift = { dmg: 1, spd: 1, reload: 1, hp: 1 };
    G.hitstop = 0;
    if (isEndless()) loadBest();
    enemyIdSeq = 1;
    G.player = makePlayer(char);
    G.player.yaw = 0;
    G.player.pitch = 0;

    try {
      G.view = buildViewmodel(char);
      if (G.vmScene) G.vmScene.add(G.view.root);
      G.view.root.position.copy(G.view.basePos);
    } catch (e) { G.view = null; }

    startWaves();
    if (G.world && G.world.reset) { try { G.world.reset(); } catch (err) {} }
    if (PG.ui) {
      if (PG.ui.setCrosshair) PG.ui.setCrosshair(1, 0);
      if (PG.ui.setObjectives) PG.ui.setObjectives([
        { text: '清剿第 1 波妖物', done: false },
        { text: '守住山海祭坛', done: false },
        { text: '击退全部 ' + WAVE_TOTAL + ' 波', done: false },
      ]);
    }
    if (PG.audio) PG.audio.music('battle');
    applyCamera(1);
    return G.state;
  }

  function pause() { if (G.state.mode === 'playing') G.state.mode = 'paused'; }
  function resume() { if (G.state.mode === 'paused') G.state.mode = 'playing'; }
  function stop() {
    clearSession();
    G.state.mode = 'idle';
    G.player = null;
    G.waves = null;
    G.char = null;
    if (PG.ui && PG.ui.setCrosshair) PG.ui.setCrosshair(0, 0);
  }

  function updateViewmodel(dt) {
    const v = G.view;
    if (!v || !G.player) return;
    const pl = G.player;
    const t = G.state.time;
    const swayX = Math.sin(pl.bobT * 0.5) * (pl.bobAmt || 0) * 1.2;
    const swayY = Math.sin(pl.bobT) * (pl.bobAmt || 0) * 0.8;
    const base = v.basePos;
    // 视觉后坐（rad）直接带动视模：上抬 + 后退，比原来的 recoil 标量更有"顶手"感
    const kickVis = pl.recoilVis;
    // 换弹三段式：下沉弃弹 → 停顿翻转 → 复位推弹
    let reloadPose = 0;
    if (pl.reloading) {
      const kk = clamp(1 - pl.reloadT / Math.max(0.01, G.char.gun.reload), 0, 1);
      reloadPose = kk < 0.34
        ? Math.sin((kk / 0.34) * Math.PI * 0.5) * 0.62
        : kk < 0.72
          ? 0.62 - ((kk - 0.34) / 0.38) * 0.09
          : (1 - (kk - 0.72) / 0.28) * 0.53;
    }
    v.root.position.x = lerp(v.root.position.x, base.x + swayX, clamp(dt * 12, 0, 1));
    v.root.position.y = lerp(v.root.position.y, base.y + swayY - pl.recoil * 0.012 - kickVis * 0.55, clamp(dt * 12, 0, 1));
    v.root.position.z = lerp(v.root.position.z, base.z + pl.recoil * 0.05 + kickVis * 1.15, clamp(dt * 14, 0, 1));
    v.root.rotation.x = lerp(v.root.rotation.x, 0.02 + pl.recoil * 0.1 + kickVis * 3.0 + reloadPose, clamp(dt * 10, 0, 1));
    v.root.rotation.z = lerp(v.root.rotation.z, -swayX * 0.6, clamp(dt * 8, 0, 1));
    v.root.rotation.y = lerp(v.root.rotation.y, 0.34 + swayX * 0.5, clamp(dt * 8, 0, 1));
    v.flash.material.opacity = Math.max(0, v.flash.material.opacity - dt * 9);
    v.ringFx.material.opacity = Math.max(0, v.ringFx.material.opacity - dt * 6);
    v.ringFx.scale.setScalar(0.5 + (1 - v.ringFx.material.opacity) * 0.9);
    if (v.buddy) {
      const kick = v.buddy.userData.kick || 0;
      v.buddy.userData.kick = Math.max(0, kick - dt * 4);
      v.buddy.position.y = -0.28 + Math.sin(t * 2.4) * 0.015 + kick * 0.03;
      v.buddy.rotation.z = Math.sin(t * 1.7) * 0.09;
      v.buddy.rotation.y = Math.PI + Math.sin(t * 0.9) * 0.12;
    }
    const k = pl.ammo / G.char.gun.ammoMax;
    v.core.material.emissiveIntensity = 0.2 + k * 0.8;
  }

  // 命中顿帧：只压缩"世界"时间，镜头 / 准星 / HUD 仍走真实 dt，避免操作发黏
  function hitstop(kind) {
    const d = FEEL.hitstop[kind] || 0;
    if (d <= 0) return;
    G.hitstop = Math.min(FEEL.hitstopMax, Math.max(G.hitstop, d));
  }

  function update(dt, input) {
    if (G.state.mode !== 'playing') { updateFx(dt * 0.25); return; }
    if (G.hitstop > 0) G.hitstop = Math.max(0, G.hitstop - dt);
    const wdt = dt * (G.hitstop > 0 ? FEEL.hitstopScale : 1);
    G.state.time += dt;
    if (G.state.comboT > 0) {
      G.state.comboT -= dt;
      if (G.state.comboT <= 0) G.state.combo = 0;
    }
    updatePlayer(dt, input || {});
    updateProjectiles(wdt);
    for (const e of G.enemies.slice()) updateEnemy(e, wdt, G.state.time);
    updatePending(wdt);
    updateWaves(wdt);
    updateFocus(dt);
    updateFx(wdt);
    applyCamera(dt);
    updateViewmodel(dt);
    pushHud(dt);
  }

  function setDifficulty(id) {
    if (!DIFFS[id]) id = DIFF_DEFAULT;
    G.diffId = id;
    G.diff = DIFFS[id];
    const pl = G.player;
    if (pl && G.char) {
      const ratio = pl.hpMax > 0 ? pl.hp / pl.hpMax : 1;
      pl.hpMax = Math.round(G.char.hp * G.diff.playerHp * (G.gift ? G.gift.hp : 1));
      pl.hp = clamp(ratio * pl.hpMax, 1, pl.hpMax);
    }
    return G.diff;
  }
  function setMode(id) {
    G.playMode = MODES[id] ? id : MODE_DEFAULT;
    if (isEndless()) loadBest();
    return G.playMode;
  }

  function setSensitivity(v) {
    const n = Number(v);
    G.sens = clamp(isFinite(n) && n > 0 ? n : 1, 0.4, 2);
    return G.sens;
  }
  function rankFor(score, win) {
    const mul = G.diff.scoreMul;
    // 无尽没有"通关"，按抵达波次给评价
    if (isEndless()) {
      const w = G.state.wave || 0;
      return w >= 25 ? 'S' : w >= 16 ? 'A' : w >= 9 ? 'B' : w >= 5 ? 'C' : 'D';
    }
    if (!win) return score > 8000 * mul ? 'B' : score > 4000 * mul ? 'C' : 'D';
    return score > 16000 * mul ? 'S' : score > 11000 * mul ? 'A' : 'B';
  }

  function winGame() {
    if (G.state.mode === 'win' || G.state.mode === 'dead') return;
    G.state.mode = 'win';
    if (PG.audio) PG.audio.music('win');
    if (G.onEnd) G.onEnd('win');
  }

  PG.game = {
    CHARS, ENEMIES, WAVES, WAVE_TOTAL,
    DIFFS, DIFF_ORDER, DIFF_DEFAULT,
    MODES, MODE_ORDER, MODE_DEFAULT, ENDLESS,
    init, start, pause, resume, stop, update, winGame,
    setDifficulty, setSensitivity, rankFor, setMode, loadBest,
    getBest() { return { wave: G.best.wave, score: G.best.score }; },
    // 调试/QA 用（仅通过 URL 参数或控制台开启，不影响正常玩法）
    setGod(v) { G.god = !!v; },
    // QA 用：走真实受击链路结束一局（验证结算与纪录写入）
    killPlayer() {
      if (!G.player || G.player.dead) return false;
      G.god = false;
      G.player.invuln = 0;
      G.player.shieldT = 0;
      hurtPlayer(9999, G.player.pos.clone().setY(1.0));
      return true;
    },
    // 直接跳到指定波次（QA 用：无尽模式的轮次/难度曲线难以靠真打覆盖）
    jumpWave(idx) {
      if (!G.waves || !G.player) return -1;
      for (const e of G.enemies.slice()) {
        if (e.aura && e.aura.parent) e.aura.parent.remove(e.aura);
        if (e.group && e.group.parent) e.group.parent.remove(e.group);
      }
      G.enemies.length = 0;
      for (const p of G.pending) { if (p.ring && p.ring.parent) p.ring.parent.remove(p.ring); }
      G.pending.length = 0;
      beginWave(Math.max(0, Math.min(999, Math.round(idx))));
      return G.state.wave;
    },
    setDmgMul(v) { G.dmgMul = v || 1; },
    getDebug() {
      const pl = G.player;
      return {
        god: !!G.god, dmgMul: G.dmgMul || 1, diff: G.diffId, wave: G.state.wave, enemies: aliveCount(),
        queue: G.waves ? G.waves.queue.length : -1,
        shots: pl ? pl.shots : -1, kills: pl ? pl.kills : -1, hits: pl ? pl.hits : -1,
        ammo: pl ? pl.ammo : -1, reloading: pl ? pl.reloading : null,
        fireCd: pl ? +pl.fireCd.toFixed(3) : -1, projectiles: G.projectiles.length,
        eprojectiles: G.eprojectiles.length, fx: G.fx.length,
        enemyStates: G.enemies.slice(0, 3).map((e) => [e.type, +e.pos.x.toFixed(1), +e.pos.z.toFixed(1), e.state, Math.round(e.hp)]),
        mode: G.state.mode,
      };
    },
    get state() { return G.state; },
    get player() { return G.player; },
    get char() { return G.char; },
    get world() { return G.world; },
    get enemies() { return G.enemies; },
    get difficulty() { return G.diff; },
    get difficultyId() { return G.diffId; },
    get mode() { return G.playMode; },
    get modeInfo() { return MODES[G.playMode] || MODES.normal; },
    get round() { return G.round; },
    get giftLv() { return G.giftLv; },
    get sensitivity() { return G.sens; },
    get focusEnemy() { return G.focus; },
    set onEnd(fn) { G.onEnd = fn; },
  };
  PG.enemyCN = CN;
})();
