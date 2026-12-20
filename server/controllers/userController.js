const pool = require("../config/pool");
const jwt = require("jsonwebtoken");
const jwtConfig = require("../config/jwt");
const axios = require("axios");
const wechatConfig = require("../config/wechat");
const { success, fail } = require("../middleware/auth");
const { safeMessage, clampPageSize, parseImages } = require("../utils/helpers");
const { getAccessToken } = require("../utils/wechatToken");
const { presentComponents } = require("./postController");
// 默认头像/昵称与旧路径归一化：与 migrations 的历史数据修复共用同一套规则
const {
  buildDefaultProfile,
  normalizeLegacyAvatarUrl,
  normalizeAnonymousAvatarUrl,
  isAnonymousAvatarUrl,
  pickAnonymousAvatar,
  isDefaultName,
} = require("../utils/defaultProfile");
// 头衔经验系统：所有经验发放统一走 expService（每日上限/终身一次在那里收口）
const { awardExp, ONCE_DAY } = require("../services/expService");
const { levelView, displayView, displayColorIndex, wornTitleLevelOf, wornColorIndexOf, extraLevelsOf, authorLevelOfRow, TITLES, TITLE_COLORS, EXP_ACTIONS } = require("../utils/levelConfig");
// 自定义头衔展示信息（进程内缓存，写操作后失效）
const customTitleCache = require("../utils/customTitleCache");

// 头衔经验的平铺展示字段（getInfo / 登录 / 主页共用一份口径）
// levelTitle 取「佩戴头衔」（2026-11-10 头衔设置）：在已解锁等级中自选，未设置跟随当前等级
// extraLevels（2026-11-25 兑换码）：兑换解锁的头衔等级集合，与等级解锁同权参与佩戴/展示
// customTitleId（2026-11-25c 自定义头衔）：非空且已发布时优先于等级头衔，
// levelTitle 回它的完整名（旧端不认 customTitle 也能显示文字，只是没有渐变）
function levelFields(exp, displayTitleLevel, extraLevels, customTitleId) {
  const v = levelView(exp);
  const custom = customTitleCache.get(customTitleId);
  if (custom) {
    return {
      exp: v.exp,
      level: v.level,
      levelTitle: custom.name,
      // 新端按这个对象渲染双段 + 渐变；旧端读不到就退回 levelTitle 纯文字
      customTitle: { id: custom.id, main: custom.main, sub: custom.sub, style: custom.style, gradient: custom.gradient },
      displayCustomTitleId: custom.id,
      expToNext: v.expToNext,
      nextLevelExp: v.nextLevelExp,
      expPercent: v.percent,
    };
  }
  const worn = displayView(exp, displayTitleLevel, extraLevels);
  return {
    exp: v.exp,
    level: v.level,
    levelTitle: worn.title,
    customTitle: null,
    displayCustomTitleId: null,
    expToNext: v.expToNext,
    nextLevelExp: v.nextLevelExp,
    expPercent: v.percent,
  };
}

// 持有的自定义头衔（sys_user.extra_custom_titles，逗号分隔的 custom_title.id）。
// 与 extra_title_levels 分开解析：那一列是「等级数字」，这里是「头衔表主键」。
function extraCustomTitlesOf(raw) {
  const text = String(raw === undefined || raw === null ? '' : raw).trim();
  if (!text) return [];
  const list = [];
  text.split(',').forEach((part) => {
    const id = parseInt(part, 10);
    if (id > 0 && list.indexOf(id) < 0) list.push(id);
  });
  return list;
}

// 资料是否完整（头像 + 昵称 + 校区，默认昵称不算）。抽成函数是为了「首次完善」+20
// 只在「从未完整 → 变完整」的那一次发放 —— 只改头衔/颜色时不能重复领。
function profileCompleted(row) {
  return !!(row && row.avatar_url && row.campus && row.nick_name && !isDefaultName(row.nick_name));
}

// 持有头衔的展示信息（经验等级页「限定头衔」分组用）：只返回仍然「已发布」的，
// 运营下架后即使持有也不再展示。worn 标记当前佩戴。
function customTitleListOf(raw, displayId) {
  const wornId = parseInt(displayId, 10) || 0;
  return extraCustomTitlesOf(raw).map((id) => {
    const v = customTitleCache.get(id);
    if (!v) return null;
    return { id: v.id, main: v.main, sub: v.sub, name: v.name, style: v.style, gradient: v.gradient, worn: v.id === wornId };
  }).filter(Boolean);
}

function parseJson(value, fallback = null) {  if (!value) return fallback;
  if (typeof value === 'object') return value;
  try { return JSON.parse(value); } catch (e) { return fallback; }
}

function parseAnonymousIdentity(value) {
  const identity = parseJson(value, null);
  if (!identity || !identity.nickName || !identity.avatarUrl) return null;
  const nickName = String(identity.nickName).trim().slice(0, 32);
  const raw = String(identity.avatarUrl).trim();
  if (raw.indexOf('/assets/avatar1/') !== 0) return null;
  // 旧文件名先纠正，纠正不了的（历史脏数据）稳定映射到池内形象 —— 个人主页里的
  // 匿名帖/评论头像同样会出现图裂，这里是最靠近数据出口的纠正点
  const normalized = normalizeAnonymousAvatarUrl(raw);
  const avatarUrl = isAnonymousAvatarUrl(normalized) ? normalized : pickAnonymousAvatar(nickName || raw);
  return { nickName, avatarUrl };
}

function mapProfilePost(item, viewerId) {
  const anonymous = parseAnonymousIdentity(item.anonymous_identity);
  const post = {
    id: item.id,
    userId: item.user_id,
    nickName: anonymous ? anonymous.nickName : (item.nick_name || '校园同学'),
    avatarUrl: anonymous ? anonymous.avatarUrl : normalizeLegacyAvatarUrl(item.avatar_url),
    campus: anonymous ? '' : (item.campus || ''),
    verified: !!item.is_verified,
    certLabel: item.cert_label || '',
    title: item.title || '',
    category: item.category,
    content: item.content,
    images: item.images,
    likeCount: item.like_count,
    commentCount: item.comment_count,
    favoriteCount: item.favorite_count,
    // 蹲贴数与访问者蹲贴态：帖子卡片 footer 的「蹲贴」项读这两列，缺失时主页/我的帖子会恒显示 0
    followCount: item.follow_count || 0,
    isFollowed: !!item.isFollowed,
    shareCount: item.share_count || 0,
    // 浏览量：SQL 是 `SELECT p.*`，论坛表里这一列一直有值，早期漏映射导致
    // 主页（自己看、别人看都一样）所有帖子的「N 浏览」恒显示 0。
    // 与 postController.mapPost 的口径保持一致（缺省 0，而不是 undefined）。
    viewCount: item.view_count || 0,
    // 置顶标记：同一个漏映射问题。帖子卡片的「置顶」角标读 post.pinned，
    // 缺失时置顶帖在主页与普通帖长得一样。
    pinned: !!item.pinned,
    // 当前访问者是否点过赞：帖子卡片 footer 的点赞按钮读它。
    // 「我的帖子」页（pages/my-posts）与主页共用本映射，但只有前者渲染 footer，
    // 所以这一列最初被漏掉时，表现为「我的帖子列表里点赞按钮永远没选中」。
    // 取不到时按 false 兜底（没有该列的查询，如「已删除帖子」列表，同样安全）。
    isLiked: !!item.isLiked,
    createdAt: item.created_at,
    // 投票等帖内组件：post-card 的 observers 依赖 post.components，主页/我的帖子漏下发
    // 会让卡片上的投票整块消失。复用 postController 的渲染视图（含投票人态），缺列安全。
    components: presentComponents(item.components, viewerId || 0),
    // 头衔经验：作者等级头衔（与 postController.mapPost 同口径；匿名帖同样下发，缺列安全）；
    // 头衔显示开关关闭时不下发（2026-11-08）；佩戴头衔优先（2026-11-10）+ 佩戴色（2026-11-11）
    // 2026-11-25c：统一走 authorLevelOfRow —— 优先返回佩戴中的自定义头衔，四条链路口径一致
    authorLevel: authorLevelOfRow(item),
    // 校园交易：价格与交易类型（仅交易帖有值，缺列/NULL 安全）
    tradeType: item.trade_type || null,
    // 校园交易「已售出」标记（2026-11-10）：卡片盖章用
    tradeSold: !!item.trade_sold,
    price: item.price === undefined ? undefined : (item.price === null ? null : Number(item.price)),
    isAnonymous: !!anonymous,
    isDeleted: Number(item.status) === 0,
  };
  return post;
}

async function getWechatPhone(phoneCode) {
  const accessToken = await getAccessToken();
  const phoneRes = await axios.post(
    `https://api.weixin.qq.com/wxa/business/getuserphonenumber?access_token=${accessToken}`,
    { code: phoneCode },
    { timeout: 5000 },
  );
  if (phoneRes.data.errcode || !(phoneRes.data.phone_info || {}).phoneNumber) {
    const detail = phoneRes.data.errmsg || "未返回手机号";
    const error = new Error("获取手机号失败: " + detail);
    error.status = 400;
    error.expose = true;
    throw error;
  }
  return phoneRes.data.phone_info.phoneNumber;
}

exports.phoneLogin = async (req, res) => {
  const { code, phoneCode } = req.body;
  if (!code) return fail(res, "缺少登录code");
  if (!phoneCode) return fail(res, "缺少手机号授权code");
  try {
    let openid;
    let phone;
    const isDev = wechatConfig.appId === "your_appid";
    if (isDev && process.env.NODE_ENV === "production") {
      return fail(res, "微信配置未完成", 500);
    }
    // 获取 openid（用于用户唯一标识）
    if (!isDev) {
      const wxRes = await axios.get(
        `https://api.weixin.qq.com/sns/jscode2session?appid=${wechatConfig.appId}&secret=${wechatConfig.appSecret}&js_code=${code}&grant_type=authorization_code`,
      );
      if (wxRes.data.errcode)
        return fail(res, "微信登录失败: " + wxRes.data.errmsg, 400);
      openid = wxRes.data.openid;
      // 获取手机号（通过 getPhoneNumber 接口）
      phone = await getWechatPhone(phoneCode);
    } else {
      openid = "dev_" + code.slice(0, 16);
      phone = "13800138000";
    }
    // 优先按手机号查找用户（手机号为登录主标识）
    let [rows] = await pool.query(
      'SELECT * FROM sys_user WHERE phone = ? AND phone <> ""',
      [phone],
    );
    if (!rows.length) {
      // 兼容旧用户：按 openid 查找
      [rows] = await pool.query("SELECT * FROM sys_user WHERE openid = ?", [
        openid,
      ]);
    }
    let user;
    if (rows.length) {
      user = rows[0];
      // 更新 openid 与手机号（若发生变更）
      if (user.openid !== openid || user.phone !== phone) {
        await pool.query(
          "UPDATE sys_user SET openid = ?, phone = ? WHERE id = ?",
          [openid, phone, user.id],
        );
        user.openid = openid;
        user.phone = phone;
      }
    } else {
      // 新用户：注册即分配非空头像与随机昵称，避免写入空头像/"校园用户"脏数据
      // （旧逻辑写入 avatar_url='' 且昵称固定"校园用户"，前端补报失败时头像永久为空）
      const defaultProfile = buildDefaultProfile()
      const [result] = await pool.query(
        "INSERT INTO sys_user (openid, nick_name, avatar_url, phone) VALUES (?, ?, ?, ?)",
        [openid, defaultProfile.nickName, defaultProfile.avatarUrl, phone],
      );
      user = {
        id: result.insertId,
        openid,
        nick_name: defaultProfile.nickName,
        avatar_url: defaultProfile.avatarUrl,
        phone,
      };
    }
    const token = jwt.sign({ userId: user.id }, jwtConfig.secret, {
      expiresIn: jwtConfig.expiresIn,
    });
    // 头衔经验：每日首次登录 +2（exp_daily 天然去重；失败不影响登录）
    awardExp(user.id, "daily_login").catch(() => {});
    success(res, {
      id: user.id,
      nickName: user.nick_name,
      avatarUrl: normalizeLegacyAvatarUrl(user.avatar_url),
      phone: user.phone,
      wechatId: user.wechat_id || '',
      gender: Number(user.gender) || 0,
      campus: user.campus || '',
      // 头衔经验：登录即带回，前端 saveUser 缓存后「我的」页可直接展示头衔
      ...levelFields(user.exp, user.display_title_level, user.extra_title_levels, user.display_custom_title_id),
      // 兑换解锁的头衔等级集合（2026-11-25 兑换码）：端上据此把兑换头衔标成「已解锁」
      extraTitleLevels: extraLevelsOf(user.extra_title_levels),
      // 自定义头衔（2026-11-25c）：持有列表 + 佩戴中的 id，端上据此渲染「限定头衔」分组
      extraCustomTitles: extraCustomTitlesOf(user.extra_custom_titles),
      customTitleList: customTitleListOf(user.extra_custom_titles, user.display_custom_title_id),
      // 头衔设置：当前佩戴的头衔等级（null = 跟随当前等级）与颜色。
      // 一律归一化后下发 —— 未解锁/表外的佩戴值不能透给客户端当「已佩戴」渲染
      displayTitleLevel: wornTitleLevelOf(user.exp, user.display_title_level, user.extra_title_levels),
      displayTitleColor: wornColorIndexOf(user.exp, user.display_title_color),
      // 头衔显示开关（本人视角始终可见，开关只控制对外展示）
      titleVisible: Number(user.title_visible) === 0 ? 0 : 1,
      role: user.role || 'user',
      token,
    });
  } catch (e) {
    fail(res, safeMessage(e), 500);
  }
};

// 游客静默登录（2026-12-17）：摄影大赛「投票 / 参赛」免登录使用。
// 前端 wx.login 拿 code 即可，不弹登录页、不需要手机号授权；服务端用 openid 找/建基础账号（phone 留 NULL），
// 后续用户再用手机号登录时，phoneLogin 会按 openid 找到该账号并补上手机号，自然完成升级合并。
exports.guestLogin = async (req, res) => {
  const code = String((req.body && req.body.code) || '').trim();
  if (!code) return fail(res, "缺少登录code");
  try {
    const isDev = wechatConfig.appId === "your_appid";
    if (isDev && process.env.NODE_ENV === "production") {
      return fail(res, "微信配置未完成", 500);
    }
    let openid;
    if (!isDev) {
      const wxRes = await axios.get(
        `https://api.weixin.qq.com/sns/jscode2session?appid=${wechatConfig.appId}&secret=${wechatConfig.appSecret}&js_code=${code}&grant_type=authorization_code`,
      );
      if (wxRes.data.errcode) return fail(res, "微信登录失败: " + wxRes.data.errmsg, 400);
      openid = wxRes.data.openid;
      if (!openid) return fail(res, "微信登录失败: 未返回 openid", 400);
    } else {
      openid = "dev_" + code.slice(0, 16);
    }
    let [rows] = await pool.query("SELECT * FROM sys_user WHERE openid = ? LIMIT 1", [openid]);
    let user;
    if (rows.length) {
      user = rows[0];
      if (Number(user.status) !== 1) return fail(res, "账号不可用", 403);
    } else {
      const defaultProfile = buildDefaultProfile();
      // phone 不写入（保持 NULL）：uk_phone 唯一索引允许多个 NULL，不影响后续手机号登录绑定
      const [result] = await pool.query(
        "INSERT INTO sys_user (openid, nick_name, avatar_url) VALUES (?, ?, ?)",
        [openid, defaultProfile.nickName, defaultProfile.avatarUrl],
      );
      user = {
        id: result.insertId,
        openid,
        nick_name: defaultProfile.nickName,
        avatar_url: defaultProfile.avatarUrl,
        phone: null,
      };
    }
    const token = jwt.sign({ userId: user.id }, jwtConfig.secret, {
      expiresIn: jwtConfig.expiresIn,
    });
    success(res, {
      id: user.id,
      nickName: user.nick_name,
      avatarUrl: normalizeLegacyAvatarUrl(user.avatar_url),
      phone: user.phone || "",
      wechatId: user.wechat_id || "",
      gender: Number(user.gender) || 0,
      campus: user.campus || "",
      ...levelFields(user.exp, user.display_title_level, user.extra_title_levels, user.display_custom_title_id),
      extraTitleLevels: extraLevelsOf(user.extra_title_levels),
      extraCustomTitles: extraCustomTitlesOf(user.extra_custom_titles),
      customTitleList: customTitleListOf(user.extra_custom_titles, user.display_custom_title_id),
      displayTitleLevel: wornTitleLevelOf(user.exp, user.display_title_level, user.extra_title_levels),
      displayTitleColor: wornColorIndexOf(user.exp, user.display_title_color),
      titleVisible: Number(user.title_visible) === 0 ? 0 : 1,
      role: user.role || "user",
      // 游客身份标记（前端无需特殊处理，仅便于排查）
      guest: !user.phone,
      token,
    });
  } catch (e) {
    fail(res, safeMessage(e), 500);
  }
};

exports.getInfo = async (req, res) => {
  try {
    const [rows] = await pool.query(
      "SELECT id, nick_name, avatar_url, student_id, real_name, is_verified, gender, campus, phone, wechat_id, exp, role, status, allow_anonymous_pm, hide_profile_posts, title_visible, display_title_level, display_title_color, extra_title_levels, display_custom_title_id, extra_custom_titles FROM sys_user WHERE id = ?",
      [req.userId],
    );
    if (!rows.length) return fail(res, "用户不存在", 404);
    const u = rows[0];
    success(res, {
      id: u.id,
      nickName: u.nick_name,
      avatarUrl: normalizeLegacyAvatarUrl(u.avatar_url),
      studentId: u.student_id,
      realName: u.real_name || "",
      isVerified: u.is_verified,
      gender: u.gender,
      campus: u.campus,
      phone: u.phone,
      wechatId: u.wechat_id || '',
      // 头衔经验（平铺字段：exp/level/levelTitle/expToNext/nextLevelExp/expPercent；头衔取佩戴值）
      ...levelFields(u.exp, u.display_title_level, u.extra_title_levels, u.display_custom_title_id),
      role: u.role || 'user',
      status: u.status,
      allowAnonymousPm: u.allow_anonymous_pm === undefined ? true : !!u.allow_anonymous_pm,
      hideProfilePosts: !!u.hide_profile_posts,
      // 兑换解锁的头衔集合（兑换码体系）＋ 归一化后的佩戴态
      extraTitleLevels: extraLevelsOf(u.extra_title_levels),
      // 自定义头衔（2026-11-25c）
      extraCustomTitles: extraCustomTitlesOf(u.extra_custom_titles),
      customTitleList: customTitleListOf(u.extra_custom_titles, u.display_custom_title_id),
      displayTitleLevel: wornTitleLevelOf(u.exp, u.display_title_level, u.extra_title_levels),
      displayTitleColor: wornColorIndexOf(u.exp, u.display_title_color),
      titleVisible: Number(u.title_visible) === 0 ? 0 : 1,
    });
  } catch (e) {
    fail(res, safeMessage(e), 500);
  }
};

// 头衔经验明细（仅本人）：等级进度 + 今日各动作已获次数（终身一次动作显示完成态）。
// 经验细节不对他人开放 —— 主页访客只能看到等级徽标（见 getProfile 的访客分支）。
exports.getExpDetail = async (req, res) => {
  try {
    const [[u]] = await pool.query("SELECT exp, display_title_level, display_title_color, extra_title_levels, display_custom_title_id, extra_custom_titles FROM sys_user WHERE id = ?", [req.userId]);
    if (!u) return fail(res, "用户不存在", 404);
    const view = levelView(u.exp);
    const [todayRows] = await pool.query(
      "SELECT action, count FROM exp_daily WHERE user_id = ? AND day = CURDATE()",
      [req.userId],
    );
    const [onceRows] = await pool.query(
      "SELECT action FROM exp_daily WHERE user_id = ? AND day = ?",
      [req.userId, ONCE_DAY],
    );
    const todayCount = {};
    todayRows.forEach((row) => { todayCount[row.action] = Number(row.count) || 0; });
    const onceDone = {};
    onceRows.forEach((row) => { onceDone[row.action] = true; });
    // 规则列表按 EXP_ACTIONS 声明顺序输出（配置改数值/加动作，这里自动跟随）
    const rules = Object.keys(EXP_ACTIONS).map((action) => {
      const rule = EXP_ACTIONS[action];
      const cap = rule.once ? 1 : rule.dailyCap;
      const used = rule.once
        ? (onceDone[action] ? 1 : 0)
        : Math.min(todayCount[action] || 0, cap);
      return {
        action,
        label: rule.label || action,
        exp: rule.exp,
        cap,
        used,
        once: !!rule.once,
        percent: cap ? Math.min(100, Math.round((used / cap) * 100)) : 0,
      };
    });
    const customWorn = customTitleCache.get(u.display_custom_title_id);
    success(res, Object.assign({}, view, {
      // 当前展示头衔（佩戴优先，未佩戴跟随等级）：与 levelFields 的 levelTitle 同口径
      // 2026-11-25c：佩戴了自定义头衔时优先返回它
      levelTitle: customWorn ? customWorn.name : displayView(u.exp, u.display_title_level, u.extra_title_levels).title,
      rules,
      // 兑换解锁的头衔等级集合（2026-11-25 兑换码）：经验等级页据此把兑换头衔标成「已解锁」
      extraTitleLevels: extraLevelsOf(u.extra_title_levels),
      // 自定义头衔（2026-11-25c）：持有列表 + 佩戴 id，经验等级页渲染「限定头衔」分组
      extraCustomTitles: extraCustomTitlesOf(u.extra_custom_titles),
      customTitleList: customTitleListOf(u.extra_custom_titles, u.display_custom_title_id),
      displayCustomTitleId: customWorn ? customWorn.id : null,
      // 当前佩戴的自定义头衔完整信息（个人中心回显「当前头衔」用）
      customTitle: customWorn
        ? { id: customWorn.id, main: customWorn.main, sub: customWorn.sub, name: customWorn.name, style: customWorn.style, gradient: customWorn.gradient }
        : null,
      // 头衔设置当前态（经验等级页回显佩戴用）；未解锁/表外的佩戴值归一化为 null。
      // 佩戴了自定义头衔时等级头衔让位：两者互斥展示（levelFields 已按 custom 优先），
      // 这里若仍回显 display_title_level，前端会把等级头衔也标成「佩戴中」——
      // 用户看到「已佩戴「开服玩家」」的提示，列表里却还勾着旧等级头衔，以为没生效。
      displayTitleLevel: customWorn ? null : wornTitleLevelOf(u.exp, u.display_title_level, u.extra_title_levels),
      displayTitleColor: wornColorIndexOf(u.exp, u.display_title_color),
    }));
  } catch (e) {
    fail(res, safeMessage(e), 500);
  }
};

// ===== 头衔兑换码（2026-11-25）=====
// 输入运营发放的兑换码，扣减 1 次额度并解锁对应头衔（写入 extra_title_levels）。
// 2026-11-25b：一个码带 max_uses 次额度，可被多个不同用户各兑换一次；
// 同一用户对同一个码只能兑一次（否则一个人能把额度刷完，而他的头衔第一次就已解锁）。
// 生成只开在管理端（adminRoutes 挂 requireAdmin），用户侧没有任何生成入口。
// 扣次 + 记明细 + 解锁必须同一事务：拆开写会出现「次数扣了、头衔没拿到」。
exports.redeemTitleCode = async (req, res) => {
  const code = String((req.body && req.body.code) || "").trim().toUpperCase();
  if (!code || code.length > 32) return fail(res, "请输入正确的兑换码", 400);
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    // FOR UPDATE：并发下同一个码的多次核销串行化，后到者看到最新的 used_count
    const [[row]] = await conn.query(
      "SELECT id, title_level, custom_title_id, status, max_uses, used_count FROM title_redeem_code WHERE code = ? FOR UPDATE",
      [code],
    );
    if (!row) { await conn.rollback(); return fail(res, "兑换码不存在，请核对后重试", 404); }
    if (Number(row.status) === 2) { await conn.rollback(); return fail(res, "该兑换码已作废", 400); }
    const maxUses = Math.max(Number(row.max_uses) || 1, 1);
    const usedCount = Math.max(Number(row.used_count) || 0, 0);
    if (usedCount >= maxUses) { await conn.rollback(); return fail(res, "该兑换码次数已用完", 400); }

    // 发放对象二选一：custom_title_id 非空 = 自定义头衔；否则按 title_level 发等级头衔
    const customId = Number(row.custom_title_id) || 0;
    const customView = customId ? customTitleCache.get(customId) : null;
    let picked = null;
    if (customId) {
      // 缓存里只有「已发布」的头衔 —— 运营下架后，手里没兑过的码也不该还能兑出它
      if (!customView) { await conn.rollback(); return fail(res, "该头衔已下架，请联系管理员", 400); }
    } else {
      picked = TITLES.find((item) => item.level === Number(row.title_level));
      if (!picked) { await conn.rollback(); return fail(res, "兑换码配置的头衔不存在，请联系管理员", 400); }
    }
    // 同一用户防重：先落明细，UNIQUE(code_id, user_id) 由数据库兜底并发重复提交
    // （自定义头衔没有等级，明细里 title_level 记 0）
    try {
      await conn.query(
        "INSERT INTO title_redeem_usage (code_id, user_id, title_level) VALUES (?, ?, ?)",
        [row.id, req.userId, picked ? picked.level : 0],
      );
    } catch (e) {
      if (e && e.code === "ER_DUP_ENTRY") {
        await conn.rollback();
        return fail(res, "你已经兑换过这个码了", 400);
      }
      throw e;
    }
    // 扣 1 次：条件更新（used_count < max_uses）保证并发下不会超发
    const [claimed] = await conn.query(
      "UPDATE title_redeem_code SET used_count = used_count + 1, used_by = ?, used_at = NOW() WHERE id = ? AND used_count < max_uses AND status = 0",
      [req.userId, row.id],
    );
    if (!claimed.affectedRows) { await conn.rollback(); return fail(res, "该兑换码次数已用完", 400); }
    // 用尽后置 status=1（列表显示「已用完」）。单独一条而不是塞进上面的 SET：
    // MySQL 的 UPDATE 赋值从左到右求值、后面能读到前面已改的值，
    // 写成 `SET used_count = used_count + 1, status = IF(used_count + 1 >= max_uses, ...)`
    // 会把 used_count 多算一次，导致最后一次额度被提前判成用完
    await conn.query(
      "UPDATE title_redeem_code SET status = 1 WHERE id = ? AND used_count >= max_uses AND status = 0",
      [row.id],
    );

    const remaining = Math.max(maxUses - usedCount - 1, 0);
    const [[me]] = await conn.query(
      "SELECT extra_title_levels, display_title_level, extra_custom_titles, display_custom_title_id FROM sys_user WHERE id = ? FOR UPDATE",
      [req.userId],
    );
    if (!me) { await conn.rollback(); return fail(res, "用户不存在", 404); }

    if (customId) {
      // 自定义头衔：写持有关系（幂等）+ 追加到 extra_custom_titles；未佩戴任何头衔时顺手佩戴
      await conn.query(
        "INSERT INTO user_custom_title (user_id, custom_title_id, source) VALUES (?, ?, 'redeem') ON DUPLICATE KEY UPDATE source = source",
        [req.userId, customId],
      );
      const owned = extraCustomTitlesOf(me.extra_custom_titles);
      if (owned.indexOf(customId) < 0) owned.push(customId);
      const wearingCustom = !me.display_custom_title_id && !me.display_title_level;
      if (wearingCustom) {
        await conn.query(
          "UPDATE sys_user SET extra_custom_titles = ?, display_custom_title_id = ? WHERE id = ?",
          [owned.join(","), customId, req.userId],
        );
      } else {
        await conn.query("UPDATE sys_user SET extra_custom_titles = ? WHERE id = ?", [owned.join(","), req.userId]);
      }
      await conn.commit();
      return success(res, { customTitleId: customId, title: customView.name, wearing: wearingCustom, remaining, maxUses });
    }

    // 等级头衔：写入解锁集合（幂等，已含不重复追加）；未佩戴任何头衔时顺手佩戴
    const extras = extraLevelsOf(me.extra_title_levels);
    if (extras.indexOf(picked.level) < 0) extras.push(picked.level);
    extras.sort((a, b) => a - b);
    let wearing = false;
    if (me.display_title_level === null || me.display_title_level === undefined || me.display_title_level === "") {
      await conn.query("UPDATE sys_user SET extra_title_levels = ?, display_title_level = ? WHERE id = ?", [extras.join(","), picked.level, req.userId]);
      wearing = true;
    } else {
      await conn.query("UPDATE sys_user SET extra_title_levels = ? WHERE id = ?", [extras.join(","), req.userId]);
    }
    await conn.commit();
    success(res, { titleLevel: picked.level, title: picked.title, wearing, remaining, maxUses });
  } catch (e) {
    try { await conn.rollback(); } catch (rollbackError) {}
    // 权益类写路径：原始错误码必须落日志 —— safeMessage 会把它降级成「数据库操作失败」，
    // 只留一句笼统提示的话线上无从定位
    console.error("[title-redeem] redeem failed:", e && e.code, e && e.message);
    fail(res, safeMessage(e), 500);
  } finally {
    conn.release();
  }
};

// 每日登录打卡（仅登录用户）：App 冷启动/回前台时由前端按自然日节流调用。
// 「每日登录」不能只挂在 phoneLogin 上 —— 老用户 token 长期有效，不会再走登录页，
// 那样每天都拿不到经验。真正的去重口径仍是 expService 的 dailyCap=1，重复打卡不会超发。
exports.dailyActive = async (req, res) => {
  try {
    const result = await awardExp(req.userId, "daily_login");
    // 2026-11-10：补全 expAward 口径字段（action/label/todayCount），
    // 前端 awarded=true 时弹「每日登录 经验+X」深色提示；未获得（今日已领）时静默
    success(res, { awarded: result.awarded, expGained: result.expGained, todayCount: result.todayCount, action: "daily_login", label: result.label, level: result.level });
  } catch (e) {
    fail(res, safeMessage(e), 500);
  }
};

exports.getProfile = async (req, res) => {
  const profileId = parseInt(req.params.id, 10);
  const currentUserId = req.userId || 0;
  if (!profileId) return fail(res, "用户不存在", 404);
  try {
    // 匿名帖只有作者本人主页可见，访客看到的帖子数不含匿名帖
    const anonymousFilter =
      Number(currentUserId) === profileId ? "" : " AND p.anonymous_identity IS NULL";
    const [rows] = await pool.query(
      `SELECT u.id, u.nick_name, u.avatar_url, u.student_id, u.is_verified, u.gender, u.campus, u.allow_anonymous_pm, u.hide_profile_posts, u.exp, u.title_visible, u.display_title_level, u.display_title_color, u.extra_title_levels,
        IFNULL((SELECT COUNT(*) FROM forum_post p WHERE p.user_id = u.id AND p.status = 1${anonymousFilter}), 0) AS post_count,
        IFNULL((SELECT SUM(p.like_count) FROM forum_post p WHERE p.user_id = u.id AND p.status = 1), 0) AS like_received
       FROM sys_user u
       WHERE u.id = ?`,
      [profileId],
    );
    if (!rows.length) return fail(res, "用户不存在", 404);
    const u = rows[0];
    // 「隐藏主页帖子」开启后，访客视角帖子数一并按 0 下发（与 getProfilePosts 的空列表口径一致）
    const hidePostsFromVisitor = Number(u.hide_profile_posts) === 1 && Number(currentUserId) !== profileId;
    success(res, {
      id: u.id,
      nickName: u.nick_name,
      avatarUrl: normalizeLegacyAvatarUrl(u.avatar_url),
      studentId: u.student_id,
      verified: !!u.is_verified,
      gender: u.gender,
      campus: u.campus,
      major: u.is_verified ? "认证学生" : "校园用户",
      signature: "该用户还没有填写签名...",
      coverUrl: "/assets/banners/profile-cover.jpg",
      postCount: hidePostsFromVisitor ? 0 : u.post_count,
      likeReceived: u.like_received,
      // 头衔经验：等级头衔（Lv.X 头衔名）按「头衔显示」开关下发 —— 本人始终可见，
      // 访客在该用户关闭开关时不下发（前端徽标随之隐藏）；经验数值/升级进度仍仅本人可见
      ...(Number(currentUserId) === profileId
        ? levelFields(u.exp, u.display_title_level, u.extra_title_levels)
        : (Number(u.title_visible) === 0
          ? {}
          : (() => { const worn = displayView(u.exp, u.display_title_level, u.extra_title_levels); return { level: worn.level, levelTitle: worn.title } })())),
      // 本人视角额外带回归一化后的佩戴态：「我的」页刷新时据此清掉本地缓存里的过期佩戴值
      ...(Number(currentUserId) === profileId
        ? {
          displayTitleLevel: wornTitleLevelOf(u.exp, u.display_title_level, u.extra_title_levels),
          displayTitleColor: wornColorIndexOf(u.exp, u.display_title_color),
        }
        : {}),
      titleVisible: Number(u.title_visible) === 0 ? 0 : 1,
      allowAnonymousPm: u.allow_anonymous_pm === undefined ? true : !!u.allow_anonymous_pm,
      hideProfilePosts: !!u.hide_profile_posts,
    });
  } catch (e) {
    fail(res, safeMessage(e), 500);
  }
};

exports.getProfilePosts = async (req, res) => {
  const profileId = parseInt(req.params.id, 10);
  const currentUserId = req.userId || 0;
  if (!profileId) return fail(res, "用户不存在", 404);
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const pageSize = Math.min(50, Math.max(1, parseInt(req.query.pageSize, 10) || 30));
  const offset = (page - 1) * pageSize;
  try {
    // 「隐藏主页帖子」开启后访客拿不到帖子列表，仅作者本人可见；查不到用户按未隐藏处理（旧行为：空列表）
    const [targetUsers] = await pool.query('SELECT hide_profile_posts FROM sys_user WHERE id = ?', [profileId]);
    if (Number((targetUsers[0] || {}).hide_profile_posts) === 1 && Number(currentUserId) !== profileId) {
      return success(res, { list: [], total: 0, page, hasMore: false });
    }
    // 匿名帖仅作者本人可见，其他访客进入主页时不返回
    const anonymousFilter =
      Number(currentUserId) === profileId ? "" : " AND p.anonymous_identity IS NULL";
    const whereSql = `WHERE p.user_id = ? AND p.status = 1${anonymousFilter}`;
    const [[count], [rows]] = await Promise.all([
      pool.query(`SELECT COUNT(*) total FROM forum_post p ${whereSql}`, [profileId]),
      pool.query(
        `SELECT p.*, u.nick_name, u.avatar_url, u.campus, u.is_verified, u.cert_label, u.exp AS author_exp, u.title_visible AS author_title_visible, u.display_title_level AS author_display_title_level, u.display_title_color AS author_display_title_color, u.extra_title_levels AS author_extra_title_levels, u.display_custom_title_id AS author_custom_title_id,
            IFNULL((SELECT 1 FROM forum_like l WHERE l.post_id = p.id AND l.user_id = ?), 0) AS isLiked,
            IFNULL((SELECT 1 FROM forum_post_follow pf WHERE pf.post_id = p.id AND pf.user_id = ?), 0) AS isFollowed
         FROM forum_post p
         LEFT JOIN sys_user u ON p.user_id = u.id
         ${whereSql}
         ORDER BY p.created_at DESC
         LIMIT ? OFFSET ?`,
        // isLiked / isFollowed 子查询各引入 1 个占位符，必须都补在最前面。
        // 漏补会让后续参数整体错位：profileId 被当成 userId、pageSize 被当成 OFFSET
        // → 结果错乱或 ER_WRONG_VALUE_COUNT 500。未登录时 currentUserId 为 0，
        // 子查询恒不命中，isLiked/isFollowed 自然为 0，与「游客未点赞/未蹲贴」语义一致。
        [currentUserId, currentUserId].concat([profileId], [pageSize, offset]),
      ),
    ]);
    const total = Number(count[0].total);
    success(res, {
      list: rows.map((row) => mapProfilePost(row, currentUserId)),
      total,
      page,
      hasMore: offset + rows.length < total,
    });
  } catch (e) {
    fail(res, safeMessage(e), 500);
  }
};

exports.getMyDeletedPosts = async (req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT p.*, u.nick_name, u.avatar_url, u.campus, u.is_verified, u.cert_label
       FROM forum_post p
       LEFT JOIN sys_user u ON p.user_id = u.id
       WHERE p.user_id = ? AND p.status = 0
       ORDER BY p.updated_at DESC, p.created_at DESC
       LIMIT 50`,
      [req.userId],
    );
    success(res, { list: rows.map((row) => mapProfilePost(row, req.userId || 0)) });
  } catch (e) {
    fail(res, safeMessage(e), 500);
  }
};

exports.updateInfo = async (req, res) => {
  const { nickName, avatarUrl, gender, campus, phone, wechatId, allowAnonymousPm, hideProfilePosts, titleVisible, displayTitleLevel, displayTitleColor, displayCustomTitleId } = req.body;
  if (phone !== undefined) return fail(res, "手机号需通过微信授权更新", 400);
  try {
    const fields = [];
    const values = [];
    if (displayTitleLevel !== undefined) {
      // 头衔设置（2026-11-10）：null/空串 = 清除佩戴（恢复默认「作者」标签）；数字 = 佩戴已解锁头衔（奇数级）
      if (displayTitleLevel === null || displayTitleLevel === '') {
        fields.push("display_title_level = NULL");
      } else {
        const wanted = parseInt(displayTitleLevel, 10);
        const [me] = await pool.query("SELECT exp, extra_title_levels FROM sys_user WHERE id = ?", [req.userId]).then((r) => r[0]);
        if (!me) return fail(res, "用户不存在", 404);
        const currentLevel = levelView(me.exp).level;
        const picked = TITLES.find((item) => item.level === wanted);
        // 解锁判定（2026-11-25 兑换码）：等级达到 **或** 兑换码解锁（extra_title_levels）均可佩戴
        const unlockedByRedeem = extraLevelsOf(me.extra_title_levels).indexOf(wanted) > -1;
        if (!picked || (wanted > currentLevel && !unlockedByRedeem)) {
          return fail(res, "该头衔尚未解锁", 400);
        }
        fields.push("display_title_level = ?");
        values.push(wanted);
        // 佩戴等级头衔 = 取消限定头衔：两者互斥，只改一边的话展示层仍按 custom 优先
        // （levelFields 里 custom 在前），用户点了等级头衔看起来「没反应」。
        fields.push("display_custom_title_id = NULL");
      }
    }
    if (displayTitleColor !== undefined) {
      // 头衔颜色（2026-11-11）：null/空串 = 清除佩戴（按等级默认档）；数字 = 佩戴已解锁渐变色（1..15）
      if (displayTitleColor === null || displayTitleColor === '') {
        fields.push("display_title_color = NULL");
      } else {
        const wanted = parseInt(displayTitleColor, 10);
        const [me] = await pool.query("SELECT exp FROM sys_user WHERE id = ?", [req.userId]).then((r) => r[0]);
        if (!me) return fail(res, "用户不存在", 404);
        const currentLevel = levelView(me.exp).level;
        const entry = TITLE_COLORS[wanted - 1];
        if (!entry || wanted > currentLevel) {
          return fail(res, "该头衔颜色尚未解锁", 400);
        }
        fields.push("display_title_color = ?");
        values.push(wanted);
      }
    }
    if (displayCustomTitleId !== undefined) {
      // 自定义头衔佩戴（2026-11-25c）：null/空串 = 清除（回落到等级头衔）；
      // 数字 = 佩戴「已持有且仍已发布」的头衔 —— 运营下架后不允许再挂上
      if (displayCustomTitleId === null || displayCustomTitleId === '') {
        fields.push("display_custom_title_id = NULL");
      } else {
        const wanted = parseInt(displayCustomTitleId, 10);
        const [owned] = await pool.query(
          "SELECT custom_title_id FROM user_custom_title WHERE user_id = ? AND custom_title_id = ?",
          [req.userId, wanted],
        );
        if (!owned.length || !customTitleCache.get(wanted)) {
          return fail(res, "该头衔尚未解锁", 400);
        }
        fields.push("display_custom_title_id = ?");
        values.push(wanted);
      }
    }
    if (titleVisible !== undefined) {
      const flag = Number(titleVisible);
      if (![0, 1].includes(flag)) return fail(res, "头衔显示设置无效", 400);
      fields.push("title_visible = ?");
      values.push(flag);
    }    if (allowAnonymousPm !== undefined) {
      const flag = Number(allowAnonymousPm);
      if (![0, 1].includes(flag)) return fail(res, "分身私信设置无效", 400);
      fields.push("allow_anonymous_pm = ?");
      values.push(flag);
    }
    if (hideProfilePosts !== undefined) {
      const flag = Number(hideProfilePosts);
      if (![0, 1].includes(flag)) return fail(res, "隐藏主页帖子设置无效", 400);
      fields.push("hide_profile_posts = ?");
      values.push(flag);
    }
    if (nickName !== undefined) {
      if (typeof nickName !== "string" || !nickName.trim() || nickName.trim().length > 64) return fail(res, "昵称长度应为1至64个字符", 400);
      fields.push("nick_name = ?");
      values.push(nickName.trim());
    }
    if (avatarUrl !== undefined) {
      if (typeof avatarUrl !== "string" || avatarUrl.length > 512) return fail(res, "头像地址无效", 400);
      fields.push("avatar_url = ?");
      values.push(avatarUrl);
    }
    if (gender !== undefined) {
      if (![0, 1, 2].includes(Number(gender))) return fail(res, "性别参数无效", 400);
      fields.push("gender = ?");
      values.push(Number(gender));
    }
    if (campus !== undefined) {
      if (typeof campus !== "string" || campus.trim().length > 64) return fail(res, "校区信息无效", 400);
      fields.push("campus = ?");
      values.push(campus.trim());
    }
    // 微信号：接单前的「联系方式」校验依赖它（与手机号二选一即可），允许清空；
    // 非空时须是合法微信号（6-20位、字母开头、可含数字/下划线/减号）或 11 位手机号 ——
    // 否则对方复制到的联系方式根本加不上人，这个字段就失去意义
    if (wechatId !== undefined) {
      const wechat = typeof wechatId === "string" ? wechatId.trim() : "";
      if (wechat.length > 64) return fail(res, "微信号最长 64 个字符", 400);
      if (wechat && !/^[A-Za-z][-_A-Za-z0-9]{5,19}$/.test(wechat) && !/^1[3-9]\d{9}$/.test(wechat)) {
        return fail(res, "微信号格式不正确：6-20位，字母开头，可含数字、下划线、减号", 400);
      }
      fields.push("wechat_id = ?");
      values.push(wechat);
    }
    if (!fields.length) return fail(res, "无更新内容");
    // 只关心「资料从未完整变完整」的那一刻。改头衔/颜色/显示开关的 PUT 也要走这个接口，
    // 不能因为库里资料齐全就每次都触发 profile_complete 经验。
    const profileFieldsTouched = ["nickName", "avatarUrl", "campus"].some((key) => req.body[key] !== undefined);
    // 只在确实改了资料字段时才查旧值。注意不能写成 `profileFieldsTouched ? ... : [null]` 再解构：
    // [null] 解构 [[beforeProfile]] 会直接抛 "null is not iterable"，
    // 结果「只改头衔/颜色/开关」的请求全部 500（2026-11-27 线上复现）。
    let beforeProfile = null;
    if (profileFieldsTouched) {
      const [[row]] = await pool.query("SELECT avatar_url, nick_name, campus FROM sys_user WHERE id = ?", [req.userId]);
      beforeProfile = row || null;
    }
    values.push(req.userId);
    await pool.query(
      `UPDATE sys_user SET ${fields.join(", ")} WHERE id = ?`,
      values,
    );
    // 头衔经验：首次把「头像 + 昵称 + 校区」补齐 +20（终身一次，exp_daily 再挡一层）。
    // 字段可能分多次保存 —— 只有「更新前不完整、更新后完整」的那次才触发；
    // 后续任何资料/头衔更新都不再发。
    if (profileFieldsTouched && !profileCompleted(beforeProfile)) {
      const [[latestProfile]] = await pool.query(
        "SELECT avatar_url, nick_name, campus FROM sys_user WHERE id = ?",
        [req.userId],
      );
      if (profileCompleted(latestProfile)) {
        awardExp(req.userId, "profile_complete").catch(() => {});
      }
    }
    success(res, null);
  } catch (e) {
    fail(res, safeMessage(e), 500);
  }
};

exports.updatePhone = async (req, res) => {  const phoneCode = String(req.body.phoneCode || "").trim();
  const manualPhone = String(req.body.phone || "").trim();
  const wechatReady = wechatConfig.appId !== "your_appid" && wechatConfig.appSecret && wechatConfig.appSecret !== "your_appsecret";
  // 手动改绑仅限未配置微信凭据的本地/测试环境；生产环境必须走 getPhoneNumber 授权凭证，
  // 防止已登录会话把手机号（登录主标识）无验证改绑到任意号码
  if (manualPhone && wechatReady) return fail(res, "请通过微信手机号授权更新", 400);
  if (manualPhone && !/^1[3-9]\d{9}$/.test(manualPhone)) return fail(res, "请输入正确的11位手机号", 400);
  if (!manualPhone && !phoneCode) return fail(res, "缺少手机号授权凭证", 400);
  let phone = manualPhone;
  try {
    if (!manualPhone) {
      if (!wechatReady) {
        return fail(res, "微信配置未完成", 503);
      }
      phone = await getWechatPhone(phoneCode);
    }
    const [result] = await pool.query("UPDATE sys_user SET phone = ? WHERE id = ?", [phone, req.userId]);
    if (!result.affectedRows) return fail(res, "用户不存在", 404);
    success(res, { phone }, "手机号已更新");
  } catch (e) {
    if (e.code === "ER_DUP_ENTRY") return fail(res, "该手机号已绑定其他账号", 409);
    fail(res, safeMessage(e), e.status || 500);
  }
};

// 「学号自报认证」接口已下线：is_verified 不再接受自报来源，
// 学生认证统一走教务绑定（jw_credential），接单门槛见 errandController.accept

function formatDeletionRequest(row) {
  if (!row || row.status !== 'pending') return null
  return {
    status: row.status,
    requestedAt: row.requested_at,
    scheduledFor: row.scheduled_for
  }
}

exports.getDeletionRequest = async (req, res) => {
  try {
    const [rows] = await pool.query(
      "SELECT status, requested_at, scheduled_for FROM account_deletion_request WHERE user_id = ? LIMIT 1",
      [req.userId]
    )
    success(res, formatDeletionRequest(rows[0]))
  } catch (error) {
    fail(res, safeMessage(error), 500)
  }
}

exports.requestDeletion = async (req, res) => {
  try {
    await pool.query(
      `INSERT INTO account_deletion_request (user_id, status, requested_at, scheduled_for, cancelled_at, completed_at)
       VALUES (?, 'pending', NOW(), DATE_ADD(NOW(), INTERVAL 7 DAY), NULL, NULL)
       ON DUPLICATE KEY UPDATE status = 'pending', requested_at = NOW(), scheduled_for = DATE_ADD(NOW(), INTERVAL 7 DAY), cancelled_at = NULL, completed_at = NULL`,
      [req.userId]
    )
    const [rows] = await pool.query(
      "SELECT status, requested_at, scheduled_for FROM account_deletion_request WHERE user_id = ? LIMIT 1",
      [req.userId]
    )
    success(res, formatDeletionRequest(rows[0]), '注销申请已提交')
  } catch (error) {
    fail(res, safeMessage(error), 500)
  }
}

exports.cancelDeletion = async (req, res) => {
  try {
    const [result] = await pool.query(
      "UPDATE account_deletion_request SET status = 'cancelled', cancelled_at = NOW() WHERE user_id = ? AND status = 'pending'",
      [req.userId]
    )
    if (!result.affectedRows) return fail(res, '没有可撤销的注销申请', 404)
    success(res, null, '注销申请已撤销')
  } catch (error) {
    fail(res, safeMessage(error), 500)
  }
}

exports.contentCheck = async (req, res) => {
  const { content } = req.body;
  if (!content) return fail(res, "缺少内容");
  success(res, { safe: true });
};

exports.getInteractionStats = async (req, res) => {
  const userId = req.userId;
  if (!userId) return fail(res, "未登录", 401);
  try {
    // 统计口径与互动列表一致：仅统计未删除帖子（列表按 p.status=1 过滤），避免徽标数大于可见列表
    const [[likedRow]] = await pool.query(
      "SELECT COUNT(DISTINCT p.id) as count FROM forum_like x JOIN forum_post p ON p.id = x.post_id AND p.status = 1 WHERE x.user_id = ?",
      [userId],
    );
    const [[sharedRow]] = await pool.query(
      "SELECT COUNT(DISTINCT p.id) as count FROM forum_share x JOIN forum_post p ON p.id = x.post_id AND p.status = 1 WHERE x.user_id = ? AND x.status = 1",
      [userId],
    );
    const [[commentedRow]] = await pool.query(
      "SELECT COUNT(DISTINCT p.id) as count FROM forum_comment x JOIN forum_post p ON p.id = x.post_id AND p.status = 1 WHERE x.user_id = ? AND x.status = 1",
      [userId],
    );
    const [[favoritedRow]] = await pool.query(
      "SELECT COUNT(DISTINCT p.id) as count FROM forum_favorite x JOIN forum_post p ON p.id = x.post_id AND p.status = 1 WHERE x.user_id = ?",
      [userId],
    );
    success(res, {
      liked: likedRow.count,
      shared: sharedRow.count,
      commented: commentedRow.count,
      favorited: favoritedRow.count,
    });
  } catch (e) {
    fail(res, safeMessage(e), 500);
  }
};

exports.getInteractionList = async (req, res) => {
  const userId = req.userId;
  if (!userId) return fail(res, "未登录", 401);
  const type = req.params.type;
  const validTypes = ["liked", "shared", "commented", "favorited"];
  if (!validTypes.includes(type)) return fail(res, "无效类型", 400);
  const page = parseInt(req.query.page, 10) || 1;
  const pageSize = clampPageSize(req.query.pageSize);
  const offset = (page - 1) * pageSize;
  try {
    let joinTable, joinCol, extraWhere = "";
    let isLiked = 0, isFavorited = 0;
    if (type === "liked") {
      joinTable = "forum_like"; joinCol = "post_id"; isLiked = 1;
    } else if (type === "favorited") {
      joinTable = "forum_favorite"; joinCol = "post_id"; isFavorited = 1;
    } else if (type === "shared") {
      joinTable = "forum_share"; joinCol = "post_id"; extraWhere = " AND x.status = 1";
    } else {
      joinTable = "forum_comment"; joinCol = "post_id"; extraWhere = " AND x.status = 1";
    }
    const [[countRow]] = await pool.query(
      `SELECT COUNT(DISTINCT p.id) as total
       FROM ${joinTable} x
       JOIN forum_post p ON p.id = x.${joinCol} AND p.status = 1
       WHERE x.user_id = ?${extraWhere}`,
      [userId],
    );
    const distinct = type === "commented" ? "DISTINCT p.id" : "p.id";
    const [rows] = await pool.query(
      `SELECT ${distinct}, p.user_id, p.anonymous_identity, p.title, p.category, p.content, p.images,
        p.like_count, p.comment_count, p.favorite_count, p.follow_count, p.share_count, p.view_count, p.created_at,
        u.nick_name, u.avatar_url, u.campus, u.is_verified,
        IFNULL((SELECT COUNT(*) FROM forum_post fp2 WHERE fp2.user_id = p.user_id AND fp2.status = 1), 0) AS post_count
       FROM ${joinTable} x
       JOIN forum_post p ON p.id = x.${joinCol} AND p.status = 1
       LEFT JOIN sys_user u ON p.user_id = u.id
       WHERE x.user_id = ?${extraWhere}
       ORDER BY x.created_at DESC LIMIT ? OFFSET ?`,
      [userId, pageSize, offset],
    );
    const total = countRow ? countRow.total : 0;
    // 匿名帖必须换成分身身份输出，否则「已点赞/已转发/已评论/已收藏」列表里
    // 匿名帖会以作者真实昵称/头像出现（与帖子列表 mapPost 口径一致）
    success(res, {
      list: rows.map((r) => {
        const anonymous = parseAnonymousIdentity(r.anonymous_identity);
        return {
          id: r.id, userId: r.user_id,
          nickName: anonymous ? anonymous.nickName : (r.nick_name || '校园同学'),
          avatarUrl: anonymous ? anonymous.avatarUrl : normalizeLegacyAvatarUrl(r.avatar_url),
          campus: r.campus || "",
          isAnonymous: !!anonymous,
          title: r.title || "", category: r.category, content: r.content,
          images: parseImages(r.images), likeCount: r.like_count, commentCount: r.comment_count,
          favoriteCount: r.favorite_count, shareCount: r.share_count || 0, viewCount: r.view_count || 0,
          followCount: r.follow_count || 0,
          verified: !!r.is_verified, postCount: r.post_count || 0,
          isLiked: !!isLiked, isFavorited: !!isFavorited, createdAt: r.created_at,
        };
      }),
      total,
      hasMore: offset + rows.length < total,
    });
  } catch (e) {
    fail(res, safeMessage(e), 500);
  }
};
