const pool = require("../config/pool");
const { success, fail, hasPermission } = require("../middleware/auth");
const { parseImages, clampPageSize, safeMessage } = require("../utils/helpers");
const { createNotification } = require('../services/notificationService');
const { awardExp, isSelfAction } = require('../services/expService');
const { writeAdminAudit } = require('../utils/adminAudit');
// 异步内容安全检测判违规的图片地址，在所有读取出口统一过滤（P02/P14）
const mediaCheck = require('../services/mediaCheckService');
// 文本内容安全（微信 msgSecCheck v2）：发帖标题+正文在入库前过一遍
const textSecurity = require('../utils/textSecurity');
// 头衔经验：等级/头衔由 levelConfig 派生（改配置即全端生效）
const { levelView, displayView, displayColorIndex, authorLevelOfRow } = require('../utils/levelConfig');
// 兼容重命名前的旧头像路径，避免真机渲染空白（详见 utils/defaultProfile.js）
const { normalizeLegacyAvatarUrl, normalizeAnonymousAvatarUrl, isAnonymousAvatarUrl, pickAnonymousAvatar } = require('../utils/defaultProfile');

// 论坛主题统一收敛（2026-12-17）：普通帖子固定为「树洞消息」，仅「校园交易」保留独立分类
const DEFAULT_FORUM_CATEGORY = '树洞消息';
const TRADE_FORUM_CATEGORY = '校园交易';
// 历史分类值统一归并：除校园交易相关旧名外，其余旧主题全部归入「树洞消息」
const FORUM_CATEGORY_MAP = {
  '推荐': '树洞消息',
  '日常分享': '树洞消息',
  '校园活动': '树洞消息',
  '打听求助': '树洞消息',
  '学习经验': '树洞消息',
  '日常话题': '树洞消息',
  '吃瓜爆料': '树洞消息',
  '表白交友': '树洞消息',
  '失物寻物': '树洞消息',
  '树洞吐槽': '树洞消息',
  '组队拼车': '树洞消息',
  '树洞消息': '树洞消息',
  '二手': '校园交易',
  '旧书交易': '校园交易',
  '二手闲置': '校园交易',
  '校园交易': '校园交易'
};

function normalizeForumCategory(category) {
  const value = String(category || '').trim();
  if (FORUM_CATEGORY_MAP[value]) return FORUM_CATEGORY_MAP[value];
  return value === TRADE_FORUM_CATEGORY ? TRADE_FORUM_CATEGORY : DEFAULT_FORUM_CATEGORY;
}

function categoryValues(category) {
  const target = String(category || '').trim();
  if (!target || target === '最新') return [];
  const normalized = normalizeForumCategory(target);
  const legacy = Object.keys(FORUM_CATEGORY_MAP).filter((key) => FORUM_CATEGORY_MAP[key] === normalized && key !== normalized);
  const values = [normalized].concat(legacy);
  // 「树洞消息」分类同时展示「校园交易」帖子（含二手/旧书交易/二手闲置等历史交易分类名）：
  // 交易内容本来就是社区流的一部分，独立「校园交易」tab 仍只筛交易帖子。
  if (normalized === DEFAULT_FORUM_CATEGORY) {
    Object.keys(FORUM_CATEGORY_MAP).forEach((key) => {
      if (FORUM_CATEGORY_MAP[key] === TRADE_FORUM_CATEGORY && values.indexOf(key) < 0) values.push(key);
    });
  }
  return values;
}

// 「校园交易」内容自 2026-11-10 起同步进「最新」流（不再单独圈在交易页），「最新」查询不再排除任何分类。

function hiddenPostFilter(userId) {
  if (!userId) return { clause: '', params: [] };
  return {
    clause: ` AND NOT EXISTS (
      SELECT 1 FROM post_hidden_preference hp
      WHERE hp.user_id = ? AND (hp.post_id = p.id OR (hp.category <> '' AND hp.category = p.category))
    )
    AND p.user_id NOT IN (SELECT ub.blocked_id FROM user_blacklist ub WHERE ub.user_id = ?)`,
    params: [userId, userId],
  };
}

function canManagePost(req) {
  return !!(req.user && hasPermission(req.user.role, 'content.manage'));
}

function parseSingleContact(contact) {
  if (!contact || typeof contact !== 'object') return null;
  if (!contact.name || !contact.type || !contact.value) return null;
  return { name: String(contact.name), type: String(contact.type), value: String(contact.value) };
}

// 联系方式：入参兼容旧的单对象（发帖页）与新数组（发布交易页微信+手机双字段），
// 统一归一为对象数组落库/下发（最多 3 条）；历史单对象行读出时自动包成数组。
function parseContact(contact) {
  if (!contact) return null;
  let value = contact;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch (e) {
      return null;
    }
  }
  const list = (Array.isArray(value) ? value : [value]).map(parseSingleContact).filter(Boolean).slice(0, 3);
  return list.length ? list : null;
}

function parseJson(value, fallback) {
  if (!value) return fallback;
  if (typeof value === 'object') return value;
  try { return JSON.parse(value); } catch (e) { return fallback; }
}

function parseAnonymousIdentity(identity) {
  const value = parseJson(identity, null);
  if (!value || !value.nickName || !value.avatarUrl) return null;
  const nickName = String(value.nickName).trim().slice(0, 32);
  const raw = String(value.avatarUrl).trim();
  // Anonymous artwork is bundled in the mini program and must not be an arbitrary remote URL.
  if (raw.indexOf('/assets/avatar1/') !== 0) return null;
  // 旧文件名（含空格与半角括号，真机解析失败）先纠正；纠正后仍不在素材池内的
  // 历史脏数据稳定映射到池内形象，避免渲染层持续报「Failed to load image」
  const normalized = normalizeAnonymousAvatarUrl(raw);
  const avatarUrl = isAnonymousAvatarUrl(normalized) ? normalized : pickAnonymousAvatar(nickName || raw);
  return { nickName, avatarUrl };
}

function parseComponents(components) {
  const value = parseJson(components, []);
  return Array.isArray(value) ? value : [];
}

function normalizeComponents(components) {
  const input = parseComponents(components);
  const normalized = [];
  // 支持一帖最多3个投票组件
  const polls = input.filter((item) => item && item.type === 'poll');
  if (polls.length > 3) throw new Error('最多可添加3个投票组件');
  polls.forEach((poll) => {
    const options = (Array.isArray(poll.options) ? poll.options : []).map((item) => ({ text: String((item || {}).text || '').trim().slice(0, 80), votes: Number((item || {}).votes) || 0 })).filter((item) => item.text);
    if (!String(poll.question || '').trim() || options.length < 2 || options.length > 8 || !['single', 'multiple'].includes(poll.mode)) throw new Error('投票组件格式不正确');
    normalized.push({ type: 'poll', question: String(poll.question).trim().slice(0, 80), mode: poll.mode, options, voterIds: [] });
  });
  if (input.length !== normalized.length) throw new Error('不支持的帖子组件');
  return normalized;
}

function presentComponents(components, userId) {
  return parseComponents(components).map((component, index) => {
    // _key 用于前端列表渲染的唯一键（一帖可含多个投票）
    const base = Object.assign({}, component, { _key: component.type + '-' + index });
    if (base.type === 'poll') {
      const voterIds = Array.isArray(base.voterIds) ? base.voterIds : [];
      const selected = voterIds.find((record) => Number(record.userId) === Number(userId));
      base.selectedOptionIndexes = selected ? selected.optionIndexes : [];
      base.voterIds = undefined;
    }
    return base;
  });
}

// 供 userController.mapProfilePost 复用：主页帖子卡片也要下发投票等组件的渲染视图
exports.presentComponents = presentComponents;

// 头衔经验：作者等级/头衔统一由 levelConfig.authorLevelOfRow 派生（2026-11-25c）。
// 该函数同时处理三件事：头衔显示开关、佩戴优先（等级/兑换/自定义头衔）、配色归一化。
// 原先这里有一份本地实现，与评论/评价/意见三处各写一份 —— 加自定义头衔时必然漏掉一处，
// 所以收敛到唯一实现。匿名帖同样下发：端内匿名内容不给真实主页入口，等级不构成额外线索。

function mapPost(r, userId, includeContact = false) {
  const anonymousIdentity = parseAnonymousIdentity(r.anonymous_identity);
  const post = {
    id: r.id,
    userId: r.user_id,
    nickName: anonymousIdentity ? anonymousIdentity.nickName : (r.nick_name || '校园同学'),
    avatarUrl: anonymousIdentity ? anonymousIdentity.avatarUrl : normalizeLegacyAvatarUrl(r.avatar_url),
    // 校区与普通帖一致：直接取用户设置的校区（匿名不隐藏校区，与列表/详情/热榜渲染口径统一）。
    // 未设置校区时与普通帖一样返回空串，由客户端统一显示「未设置校区」。
    campus: r.campus || "",
    title: r.title || "",
    category: normalizeForumCategory(r.category),
    content: r.content,
    images: mediaCheck.filterStoredImages(parseImages(r.images)),
    likeCount: r.like_count,
    commentCount: r.comment_count,
    favoriteCount: r.favorite_count,
    followCount: r.follow_count || 0,
    shareCount: r.share_count || 0,
    viewCount: r.view_count || 0,
    verified: !!r.is_verified,
    certLabel: r.cert_label || '',
    // 头衔显示开关：作者关闭后不下发等级头衔（author_title_visible 未带的旧查询按可见处理）
    // 2026-11-11：worn = 用户主动佩戴头衔（此时展示头衔、不展示「作者」标签）；
    // color = 生效的头衔渐变色下标（佩戴色优先，否则按等级默认档）
    authorLevel: authorLevelOfRow(r),
    // 校园交易：交易类型与价格（其他分类为 NULL；DECIMAL 回来是字符串，统一转数值）
    tradeType: r.trade_type || null,
    // 校园交易「已售出」标记（2026-11-10）：展示层盖绿色印章
    tradeSold: !!r.trade_sold,
    price: r.price === undefined ? undefined : (r.price === null ? null : Number(r.price)),
    // 旧查询/客户端缓存可能没有该列，缺省视为允许
    allowAnonymousPm: r.allow_anonymous_pm === undefined ? true : !!r.allow_anonymous_pm,
    postCount: r.post_count || 0,
    isLiked: !!r.isLiked,
    isFavorited: !!r.isFavorited,
    isFollowed: !!r.isFollowed,
    pinned: !!r.pinned,
    reviewNote: r.review_note || '',
    createdAt: r.created_at,
    components: presentComponents(r.components, userId),
    isAnonymous: !!anonymousIdentity,
  };
  if (includeContact) post.contact = parseContact(r.contact);
  return post;
}

exports.list = async (req, res) => {
  const page = parseInt(req.query.page, 10) || 1;
  const pageSize = clampPageSize(req.query.pageSize);
  const category = req.query.category || "";
  const offset = (page - 1) * pageSize;
  const userId = req.userId || 0;
  try {
    let where = "WHERE p.status = 1";
    const params = [];
    const categoryFilter = categoryValues(category);
    if (categoryFilter.length) {
      where += ` AND p.category IN (${categoryFilter.map(() => '?').join(', ')})`;
      params.push(...categoryFilter);
    }
    // 无分类（「最新」）时不做任何排除：校园交易内容已同步进「最新」流
    const hidden = hiddenPostFilter(userId);
    where += hidden.clause;
    params.push(...hidden.params);
    const [countRows] = await pool.query(
      `SELECT COUNT(*) as total FROM forum_post p ${where}`,
      params,
    );
    const [rows] = await pool.query(
      `SELECT p.*, u.nick_name, u.avatar_url, u.campus, u.is_verified, u.cert_label, u.allow_anonymous_pm, u.exp AS author_exp, u.title_visible AS author_title_visible, u.display_title_level AS author_display_title_level, u.display_title_color AS author_display_title_color, u.extra_title_levels AS author_extra_title_levels, u.display_custom_title_id AS author_custom_title_id,
        IFNULL((SELECT COUNT(*) FROM forum_post fp2 WHERE fp2.user_id = p.user_id AND fp2.status = 1), 0) AS post_count,
        IFNULL((SELECT 1 FROM forum_like l WHERE l.post_id = p.id AND l.user_id = ?), 0) AS isLiked,
        IFNULL((SELECT 1 FROM forum_favorite f WHERE f.post_id = p.id AND f.user_id = ?), 0) AS isFavorited,
        IFNULL((SELECT 1 FROM forum_post_follow pf WHERE pf.post_id = p.id AND pf.user_id = ?), 0) AS isFollowed
       FROM forum_post p LEFT JOIN sys_user u ON p.user_id = u.id ${where} ORDER BY p.pinned DESC, p.created_at DESC LIMIT ? OFFSET ?`,
      // SELECT 里有 3 个 ?（isLiked / isFavorited / isFollowed），必须补够 3 个 userId，
      // 否则后续参数整体错位：把 WHERE 的占位符当成 isFollowed，LIMIT/OFFSET 也一起挪位
      // → 未登录时报 ER_WRONG_VALUE_COUNT，接口 500。
      [userId, userId, userId].concat(params, [pageSize, offset]),
    );
    const total = countRows[0].total;
    success(res, {
      list: rows.map((r) => mapPost(r, userId)),
      total,
      hasMore: offset + pageSize < total,
    });
  } catch (e) {
    fail(res, safeMessage(e), 500);
  }
};

exports.detail = async (req, res) => {
  const userId = req.userId || 0;
  try {
    const hidden = hiddenPostFilter(userId);
    const [rows] = await pool.query(
      `SELECT p.*, u.nick_name, u.avatar_url, u.campus, u.is_verified, u.cert_label, u.allow_anonymous_pm, u.exp AS author_exp, u.title_visible AS author_title_visible, u.display_title_level AS author_display_title_level, u.display_title_color AS author_display_title_color, u.extra_title_levels AS author_extra_title_levels, u.display_custom_title_id AS author_custom_title_id,
        IFNULL((SELECT COUNT(*) FROM forum_post fp2 WHERE fp2.user_id = p.user_id AND fp2.status = 1), 0) AS post_count,
        IFNULL((SELECT 1 FROM forum_like l WHERE l.post_id = p.id AND l.user_id = ?), 0) AS isLiked,
        IFNULL((SELECT 1 FROM forum_favorite f WHERE f.post_id = p.id AND f.user_id = ?), 0) AS isFavorited,
        IFNULL((SELECT 1 FROM forum_post_follow pf WHERE pf.post_id = p.id AND pf.user_id = ?), 0) AS isFollowed
       FROM forum_post p LEFT JOIN sys_user u ON p.user_id = u.id WHERE p.id = ? AND p.status = 1${hidden.clause}`,
      [userId, userId, userId, req.params.id].concat(hidden.params),
    );
    if (!rows.length) return fail(res, "帖子不存在", 404);
    // 浏览量：每次打开详情都 +1（含作者与游客），post_view 仅记录独立访客
    if (userId) {
      await pool.query('INSERT IGNORE INTO post_view (post_id, user_id) VALUES (?, ?)', [rows[0].id, userId]);
    }
    await pool.query('UPDATE forum_post SET view_count = view_count + 1 WHERE id = ?', [rows[0].id]);
    rows[0].view_count = Number(rows[0].view_count || 0) + 1;
    success(res, mapPost(rows[0], userId, true));
  } catch (e) {
    fail(res, safeMessage(e), 500);
  }
};

exports.search = async (req, res) => {
  const keyword = String(req.query.keyword || '').trim();
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const pageSize = clampPageSize(req.query.pageSize);
  const offset = (page - 1) * pageSize;
  const userId = req.userId || 0;
  if (!keyword) return fail(res, '请输入搜索关键词');
  try {
    const like = `%${keyword}%`;
    const hidden = hiddenPostFilter(userId);
    const where = 'WHERE p.status = 1 AND (p.title LIKE ? OR p.content LIKE ? OR p.category LIKE ?)' + hidden.clause;
    const queryParams = [like, like, like].concat(hidden.params);
    const [[count]] = await pool.query(`SELECT COUNT(*) AS total FROM forum_post p ${where}`, queryParams);
    const [rows] = await pool.query(
      `SELECT p.*, u.nick_name, u.avatar_url, u.campus, u.is_verified, u.cert_label, u.allow_anonymous_pm, u.exp AS author_exp, u.title_visible AS author_title_visible, u.display_title_level AS author_display_title_level, u.display_title_color AS author_display_title_color, u.extra_title_levels AS author_extra_title_levels, u.display_custom_title_id AS author_custom_title_id,
        IFNULL((SELECT COUNT(*) FROM forum_post fp2 WHERE fp2.user_id = p.user_id AND fp2.status = 1), 0) AS post_count,
        IFNULL((SELECT 1 FROM forum_like l WHERE l.post_id = p.id AND l.user_id = ?), 0) AS isLiked,
        IFNULL((SELECT 1 FROM forum_favorite f WHERE f.post_id = p.id AND f.user_id = ?), 0) AS isFavorited,
        IFNULL((SELECT 1 FROM forum_post_follow pf WHERE pf.post_id = p.id AND pf.user_id = ?), 0) AS isFollowed
       FROM forum_post p LEFT JOIN sys_user u ON p.user_id = u.id ${where}
       ORDER BY p.created_at DESC LIMIT ? OFFSET ?`,
      [userId, userId, userId].concat(queryParams, [pageSize, offset]),
    );
    success(res, { list: rows.map((row) => mapPost(row, userId)), total: count.total, hasMore: offset + pageSize < count.total });
  } catch (e) {
    fail(res, safeMessage(e), 500);
  }
};

exports.create = async (req, res) => {
  const { title, category, content, images, videos, contact, anonymousIdentity, components } = req.body;
  if (typeof title === 'string' && title.trim().length > 128) return fail(res, '标题不能超过128个字符');
  if (typeof content === 'string' && content.trim().length > 2500) return fail(res, '内容不能超过2500个字符');
  if (videos !== undefined && (!Array.isArray(videos) || videos.some((url) => typeof url !== 'string' || !/^https:\/\//.test(url)))) return fail(res, '视频必须先上传并完成安全审核');
  // 纯图片/视频帖子允许无文字内容
  const imageList = Array.isArray(images) ? images : [];
  const videoList = Array.isArray(videos) ? videos : [];
  if ((!content || !content.trim()) && !imageList.length && !videoList.length) return fail(res, "请输入内容或上传图片/视频");
  const normalizedContact = parseContact(contact);
  if (contact && !normalizedContact) return fail(res, '联系方式格式不正确');
  if (normalizedContact && normalizedContact.some((item) => !['手机号码', '微信账号', 'QQ账号'].includes(item.type))) return fail(res, '不支持的联系方式类型');
  // 校园交易专用字段（2026-11-06 独立发布表单）：交易类型（出售/求购，默认出售）与价格（选填 = 面议）。
  // 仅校园交易分类落库，其他分类恒为 NULL —— 列就位但普通帖不受影响
  const normalizedTradeCategory = normalizeForumCategory(category);
  let tradeType = null;
  let price = null;
  if (normalizedTradeCategory === '校园交易') {
    tradeType = ['出售', '求购'].includes(String(req.body.tradeType || '').trim()) ? String(req.body.tradeType).trim() : '出售';
    const rawPrice = req.body.price;
    if (rawPrice !== undefined && rawPrice !== null && String(rawPrice).trim() !== '') {
      const n = Number(rawPrice);
      if (!Number.isFinite(n) || n <= 0 || n > 99999) return fail(res, '价格需为 0.01 - 99999 元');
      price = Math.round(n * 100) / 100;
    }
  }
  try {
    const normalizedAnonymousIdentity = parseAnonymousIdentity(anonymousIdentity);
    if (anonymousIdentity && !normalizedAnonymousIdentity) return fail(res, '分身身份格式不正确');
    const normalizedComponents = normalizeComponents(components);
    // 文本内容安全：标题 + 正文合并检测（图片单独走上传时的 img_sec_check）。
    // 纯图片/视频帖没有文本时 composeText 返回空串，checkText 直接跳过。
    await textSecurity.checkText(textSecurity.composeText(title, content), {
      openid: req.user && req.user.openid,
      scene: textSecurity.SCENE.FORUM
    });
    const media = (images || []).concat(
      (videos || []).map((url) => ({ type: "video", url })),
    );
    const [result] = await pool.query(
      "INSERT INTO forum_post (user_id, title, category, trade_type, price, content, images, contact, anonymous_identity, components) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      [
        req.userId,
        (title || "").trim().slice(0, 128),
        normalizeForumCategory(category) || DEFAULT_FORUM_CATEGORY,
        tradeType,
        price,
        content.trim(),
        JSON.stringify(media),
        normalizedContact ? JSON.stringify(normalizedContact) : null,
        normalizedAnonymousIdentity ? JSON.stringify(normalizedAnonymousIdentity) : null,
        normalizedComponents.length ? JSON.stringify(normalizedComponents) : null,
      ],
    );
    // 头衔经验：发帖 +10（每日前 5 帖有效，见 levelConfig）；发放结果随响应下发，客户端弹「经验+X」
    const expAward = await awardExp(req.userId, 'post_create');
    success(res, { id: result.insertId, expAward: expAward.awarded ? expAward : null });
  } catch (e) {
    // 内容安全命中/服务不可用会带 status + expose，需原样返回给用户
    fail(res, e && e.expose ? e.message : safeMessage(e), (e && e.status) || 500);
  }
};

exports.vote = async (req, res) => {
  const postId = Number(req.params.id);
  const optionIndexes = Array.isArray(req.body.optionIndexes) ? req.body.optionIndexes.map(Number) : [];
  if (!postId || !optionIndexes.length) return fail(res, '请选择投票选项');
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [rows] = await conn.query('SELECT components FROM forum_post WHERE id = ? AND status = 1 FOR UPDATE', [postId]);
    if (!rows.length) throw new Error('帖子不存在');
    const components = parseComponents(rows[0].components);
    // 支持一帖多投票：pollIndex 指定第几个投票，缺省投第一个
    const polls = components.filter((item) => item.type === 'poll');
    const requestedPollIndex = Number(req.body.pollIndex);
    const pollIndex = Number.isInteger(requestedPollIndex) && requestedPollIndex >= 0 ? requestedPollIndex : 0;
    const poll = polls[pollIndex];
    if (!poll) throw new Error('投票不存在');
    const validIndexes = [...new Set(optionIndexes)].filter((index) => Number.isInteger(index) && index >= 0 && index < poll.options.length);
    if (!validIndexes.length || (poll.mode === 'single' && validIndexes.length !== 1)) throw new Error('投票选项不正确');
    poll.voterIds = Array.isArray(poll.voterIds) ? poll.voterIds : [];
    if (poll.voterIds.some((record) => Number(record.userId) === Number(req.userId))) throw new Error('你已经投过票了');
    // P19：投票明细落表，靠 uk_poll_vote(post_id, poll_index, user_id) 提供数据库级唯一约束。
    // 同一事务内先插明细再改 JSON，并发重复投票（双击、多端同时提交）会被唯一键挡下；
    // JSON 里的 voterIds 继续作为展示与历史数据兜底，读路径不变。
    await conn.query(
      'INSERT INTO forum_poll_vote (post_id, poll_index, option_indexes, user_id) VALUES (?, ?, ?, ?)',
      [postId, pollIndex, validIndexes.join(','), req.userId],
    );
    validIndexes.forEach((index) => { poll.options[index].votes = (Number(poll.options[index].votes) || 0) + 1; });
    poll.voterIds.push({ userId: req.userId, optionIndexes: validIndexes });
    await conn.query('UPDATE forum_post SET components = ? WHERE id = ?', [JSON.stringify(components), postId]);
    await conn.commit();
    success(res, { components: presentComponents(components, req.userId) });
  } catch (e) {
    await conn.rollback();
    // 唯一键冲突就是重复投票，给前端明确的文案而不是「数据库操作失败」
    if (e && e.code === 'ER_DUP_ENTRY') return fail(res, '你已经投过票了', 400);
    fail(res, safeMessage(e), e.message === '帖子不存在' ? 404 : 400);
  } finally { conn.release(); }
};

exports.remove = async (req, res) => {
  const postId = Number(req.params.id);
  if (!Number.isInteger(postId) || postId <= 0) return fail(res, '帖子不存在', 404);
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [posts] = await conn.query('SELECT user_id FROM forum_post WHERE id = ? FOR UPDATE', [postId]);
    if (!posts.length) {
      await conn.rollback();
      return fail(res, '帖子不存在', 404);
    }
    if (Number(posts[0].user_id) !== Number(req.userId) && !canManagePost(req)) {
      await conn.rollback();
      return fail(res, '无权删除该帖子', 403);
    }
    // Keep the post record so its owner can review deleted content later.
    // Public feeds and profile pages already filter to status = 1.
    const [result] = await conn.query('UPDATE forum_post SET status = 0, pinned = 0 WHERE id = ? AND status <> 0', [postId]);
    if (!result.affectedRows) throw new Error('帖子删除失败');
    await conn.commit();
    if (canManagePost(req)) {
      try {
        await writeAdminAudit(req, 'post.delete', 'post', postId, {});
      } catch (auditError) {
        console.error('[admin-audit]', auditError.message);
      }
    }
    success(res, null);
  } catch (e) {
    await conn.rollback();
    fail(res, safeMessage(e), 500);
  } finally {
    conn.release();
  }
};

// 「我删除的-隐藏」列表：用户手动隐藏（不感兴趣）的帖子，含已删除的帖子
exports.hiddenList = async (req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT hp.created_at AS hidden_at, p.*, u.nick_name, u.avatar_url, u.campus, u.is_verified, u.cert_label, u.allow_anonymous_pm, u.exp AS author_exp, u.title_visible AS author_title_visible, u.display_title_level AS author_display_title_level, u.display_title_color AS author_display_title_color, u.extra_title_levels AS author_extra_title_levels, u.display_custom_title_id AS author_custom_title_id
       FROM post_hidden_preference hp
       JOIN forum_post p ON p.id = hp.post_id
       LEFT JOIN sys_user u ON p.user_id = u.id
       WHERE hp.user_id = ?
       ORDER BY hp.created_at DESC
       LIMIT 100`,
      [req.userId],
    );
    success(res, {
      list: rows.map((r) => Object.assign(mapPost(r, req.userId), {
        hiddenAt: r.hidden_at,
        isPostDeleted: Number(r.status) === 0,
      })),
    });
  } catch (e) {
    fail(res, safeMessage(e), 500);
  }
};

// 取消隐藏：删除偏好记录后，该帖与其分类重新对用户可见
exports.unhide = async (req, res) => {
  const postId = Number(req.params.postId);
  if (!Number.isInteger(postId) || postId <= 0) return fail(res, '帖子不存在', 404);
  try {
    await pool.query('DELETE FROM post_hidden_preference WHERE user_id = ? AND post_id = ?', [req.userId, postId]);
    success(res, null, '已取消隐藏');
  } catch (e) {
    fail(res, safeMessage(e), 500);
  }
};

exports.hideAsNotInterested = async (req, res) => {
  const postId = Number(req.params.id);
  if (!Number.isInteger(postId) || postId <= 0) return fail(res, '帖子不存在', 404);
  try {
    const [posts] = await pool.query('SELECT id, category, user_id FROM forum_post WHERE id = ? AND status = 1', [postId]);
    if (!posts.length) return fail(res, '帖子不存在', 404);
    // scope=author 拉黑作者：屏蔽其全部帖子并加入黑名单（可在黑名单管理解除）
    // 其余情况（scope=post 或默认）仅隐藏这一条帖子，不影响同分类其他内容
    const scope = (req.body || {}).scope === 'author' ? 'author' : 'post';
    if (scope === 'author') {
      const authorId = Number(posts[0].user_id);
      if (authorId === Number(req.userId)) return fail(res, '不能拉黑自己', 400);
      const [users] = await pool.query('SELECT id FROM sys_user WHERE id = ? AND status = 1', [authorId]);
      if (!users.length) return fail(res, '用户不存在', 404);
      await pool.query('INSERT IGNORE INTO user_blacklist (user_id, blocked_id) VALUES (?, ?)', [req.userId, authorId]);
    }
    await pool.query(
      `INSERT INTO post_hidden_preference (user_id, post_id, category)
       VALUES (?, ?, '')
       ON DUPLICATE KEY UPDATE category = '', created_at = CURRENT_TIMESTAMP`,
      [req.userId, postId],
    );
    if (canManagePost(req)) {
      try {
        await writeAdminAudit(req, 'post.not_interested', 'post', postId, { scope });
      } catch (auditError) {
        console.error('[admin-audit]', auditError.message);
      }
    }
    success(res, { postId, scope });
  } catch (e) {
    fail(res, safeMessage(e), 500);
  }
};

exports.updateReviewNote = async (req, res) => {
  const postId = Number(req.params.id);
  const reviewNote = String((req.body || {}).reviewNote || '').trim();
  if (!Number.isInteger(postId) || postId <= 0) return fail(res, '帖子不存在', 404);
  if (!reviewNote || reviewNote.length > 255) return fail(res, '备注需在 1 到 255 个字符之间');
  try {
    const [result] = await pool.query(
      'UPDATE forum_post SET review_note = ? WHERE id = ?',
      [reviewNote, postId],
    );
    if (!result.affectedRows) return fail(res, '帖子不存在', 404);
    try {
      await writeAdminAudit(req, 'post.review_note', 'post', postId, { reviewNote });
    } catch (auditError) {
      console.error('[admin-audit]', auditError.message);
    }
    success(res, { reviewNote });
  } catch (e) {
    fail(res, safeMessage(e), 500);
  }
};

exports.like = async (req, res) => {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [exist] = await conn.query(
      "SELECT id FROM forum_like WHERE post_id = ? AND user_id = ?",
      [req.params.id, req.userId],
    );
    if (exist.length) {
      const [removed] = await conn.query(
        "DELETE FROM forum_like WHERE post_id = ? AND user_id = ?",
        [req.params.id, req.userId],
      );
      // affectedRows === 0：明细已被并发请求删掉，计数器不能再减（P22）
      if (!removed || removed.affectedRows !== 0) {
        await conn.query(
          "UPDATE forum_post SET like_count = GREATEST(like_count - 1, 0) WHERE id = ?",
          [req.params.id],
        );
      }
      await conn.commit();
      success(res, { liked: false });
    } else {
      // INSERT IGNORE + 唯一键 uk_post_user：并发双击只有一次真正插入成功（P22）
      const [added] = await conn.query(
        "INSERT IGNORE INTO forum_like (post_id, user_id) VALUES (?, ?)",
        [req.params.id, req.userId],
      );
      if (!added || added.affectedRows !== 0) {
        await conn.query(
          "UPDATE forum_post SET like_count = like_count + 1 WHERE id = ?",
          [req.params.id],
        );
      }
      await conn.commit();
      const [posts] = await pool.query('SELECT user_id, title FROM forum_post WHERE id = ?', [req.params.id]);
      if (posts.length && Number(posts[0].user_id) !== Number(req.userId)) {
        // 头衔经验：作者收到点赞 +2（每日上限见 levelConfig；自赞不发）
        awardExp(posts[0].user_id, 'post_liked').catch(() => {});
        const [actors] = await pool.query('SELECT id, nick_name, avatar_url FROM sys_user WHERE id = ?', [req.userId]);
        const actor = actors.length ? { id: actors[0].id, nickName: actors[0].nick_name, avatarUrl: actors[0].avatar_url } : null;
        createNotification({
          userId: posts[0].user_id,
          type: 'like',
          title: '你的帖子收到了点赞',
          content: '帖子被点赞',
          relatedId: req.params.id,
          actorUserId: actor ? actor.id : null,
          actorNick: actor ? actor.nickName : '',
          actorAvatar: actor ? actor.avatarUrl : '',
          postTitle: posts[0].title || ''
        }).catch(() => {});
      }
      // 头衔经验：点赞者本人获得（每日上限见 levelConfig；赞自己的帖子不发，防自刷）。
      // 2026-11-10：取消「同一条只发一次」去重 —— 重复点赞正常计次发经验，
      // 达到每日上限时 expAward=null，客户端回落显示「点赞成功」
      const selfLike = posts.length && Number(posts[0].user_id) === Number(req.userId);
      const likeExpAward = !selfLike ? await awardExp(req.userId, 'post_like') : { awarded: false };
      success(res, { liked: true, expAward: likeExpAward.awarded ? likeExpAward : null });
    }
  } catch (e) {
    await conn.rollback();
    fail(res, safeMessage(e), 500);
  } finally {
    conn.release();
  }
};

exports.favorite = async (req, res) => {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [exist] = await conn.query(
      "SELECT id FROM forum_favorite WHERE post_id = ? AND user_id = ?",
      [req.params.id, req.userId],
    );
    if (exist.length) {
      const [removed] = await conn.query(
        "DELETE FROM forum_favorite WHERE post_id = ? AND user_id = ?",
        [req.params.id, req.userId],
      );
      // 同上：只有明细真被删除才扣计数（P22）
      if (!removed || removed.affectedRows !== 0) {
        await conn.query(
          "UPDATE forum_post SET favorite_count = GREATEST(favorite_count - 1, 0) WHERE id = ?",
          [req.params.id],
        );
      }
      await conn.commit();
      success(res, { favorited: false });
    } else {
      const [added] = await conn.query(
        "INSERT IGNORE INTO forum_favorite (post_id, user_id) VALUES (?, ?)",
        [req.params.id, req.userId],
      );
      if (!added || added.affectedRows !== 0) {
        await conn.query(
          "UPDATE forum_post SET favorite_count = favorite_count + 1 WHERE id = ?",
          [req.params.id],
        );
      }
      await conn.commit();
      success(res, { favorited: true });
    }
  } catch (e) {
    await conn.rollback();
    fail(res, safeMessage(e), 500);
  } finally {
    conn.release();
  }
};

// 蹲贴：切换「蹲」一篇帖子。与点赞/收藏同一套约定——明细表 forum_post_follow
// 与 forum_post.follow_count 计数器在同一事务内双写，返回真实落库后的数值供前端纠偏。
exports.follow = async (req, res) => {
  const postId = parseInt(req.params.id, 10);
  if (!postId) return fail(res, '帖子不存在', 404);
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [posts] = await conn.query('SELECT id FROM forum_post WHERE id = ? AND status = 1', [postId]);
    if (!posts.length) {
      await conn.rollback();
      return fail(res, '帖子不存在', 404);
    }
    const [exist] = await conn.query(
      'SELECT id FROM forum_post_follow WHERE post_id = ? AND user_id = ?',
      [postId, req.userId],
    );
    let followed;
    if (exist.length) {
      const [removed] = await conn.query('DELETE FROM forum_post_follow WHERE post_id = ? AND user_id = ?', [postId, req.userId]);
      // 明细真被删掉才扣计数（P22）
      if (!removed || removed.affectedRows !== 0) {
        await conn.query('UPDATE forum_post SET follow_count = GREATEST(follow_count - 1, 0) WHERE id = ?', [postId]);
      }
      followed = false;
    } else {
      const [added] = await conn.query('INSERT IGNORE INTO forum_post_follow (post_id, user_id) VALUES (?, ?)', [postId, req.userId]);
      if (!added || added.affectedRows !== 0) {
        await conn.query('UPDATE forum_post SET follow_count = follow_count + 1 WHERE id = ?', [postId]);
      }
      followed = true;
    }
    const [countRows] = await conn.query('SELECT follow_count FROM forum_post WHERE id = ?', [postId]);
    await conn.commit();
    // 头衔经验：帖子被蹲贴，作者 +2（每日上限见 levelConfig；蹲自己的帖不发）
    if (followed) {
      const [[followPost]] = await pool.query('SELECT user_id FROM forum_post WHERE id = ?', [postId]);
      if (followPost && !isSelfAction(req.userId, followPost.user_id)) {
        awardExp(followPost.user_id, 'post_followed').catch(() => {});
      }
    }
    success(res, {
      followed,
      followCount: countRows.length ? (Number(countRows[0].follow_count) || 0) : 0,
    });
  } catch (e) {
    await conn.rollback();
    fail(res, safeMessage(e), 500);
  } finally {
    conn.release();
  }
};

// 蹲贴列表（消息页「蹲贴」标签页）
//   type=mine   我蹲过的帖子（按蹲贴时间倒序）
//   type=theirs 其他用户蹲过的我的帖子（按最近被蹲时间倒序，附蹲贴者昵称预览）
// 两个列表都不做 GROUP BY：theirs 用相关子查询取「最近被蹲时间」，避免 p.* 与
// ONLY_FULL_GROUP_BY 冲突（同库里其它聚合查询踩过这个坑）。
exports.followedList = async (req, res) => {
  const userId = req.userId;
  if (!userId) return fail(res, '未登录', 401);
  const type = req.query.type === 'theirs' ? 'theirs' : 'mine';
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const pageSize = clampPageSize(req.query.pageSize, 20);
  const offset = (page - 1) * pageSize;
  const baseSelect = `SELECT p.*, u.nick_name, u.avatar_url, u.campus, u.is_verified, u.cert_label, u.allow_anonymous_pm, u.exp AS author_exp, u.title_visible AS author_title_visible, u.display_title_level AS author_display_title_level, u.display_title_color AS author_display_title_color, u.extra_title_levels AS author_extra_title_levels, u.display_custom_title_id AS author_custom_title_id,
      IFNULL((SELECT COUNT(*) FROM forum_post fp2 WHERE fp2.user_id = p.user_id AND fp2.status = 1), 0) AS post_count,
      IFNULL((SELECT 1 FROM forum_like l WHERE l.post_id = p.id AND l.user_id = ?), 0) AS isLiked`;
  try {
    if (type === 'mine') {
      const [[count]] = await pool.query(
        `SELECT COUNT(*) AS total FROM forum_post_follow f
         JOIN forum_post p ON p.id = f.post_id AND p.status = 1
         WHERE f.user_id = ?`,
        [userId],
      );
      const [rows] = await pool.query(
        `${baseSelect}, 1 AS isFollowed, f.created_at AS followed_at
         FROM forum_post_follow f
         JOIN forum_post p ON p.id = f.post_id AND p.status = 1
         LEFT JOIN sys_user u ON p.user_id = u.id
         WHERE f.user_id = ?
         ORDER BY f.created_at DESC LIMIT ? OFFSET ?`,
        // baseSelect 里的 isLiked 子查询占 1 个 userId，必须补在最前，
        // 否则后面的 f.user_id / LIMIT / OFFSET 整体错位
        [userId, userId, pageSize, offset],
      );
      return success(res, {
        list: rows.map((r) => Object.assign(mapPost(r, userId), { followedAt: r.followed_at, squatUsers: [] })),
        total: count.total,
        hasMore: offset + pageSize < count.total,
      });
    }

    // 其他用户蹲过的我的帖子：只要有人（非我自己）蹲过就展示
    const [[count]] = await pool.query(
      `SELECT COUNT(*) AS total FROM forum_post p
       WHERE p.user_id = ? AND p.status = 1
         AND EXISTS (SELECT 1 FROM forum_post_follow f WHERE f.post_id = p.id AND f.user_id <> ?)`,
      [userId, userId],
    );
    const [rows] = await pool.query(
      `${baseSelect},
        IFNULL((SELECT 1 FROM forum_post_follow pf WHERE pf.post_id = p.id AND pf.user_id = ?), 0) AS isFollowed,
        (SELECT MAX(f3.created_at) FROM forum_post_follow f3 WHERE f3.post_id = p.id AND f3.user_id <> ?) AS last_followed_at
       FROM forum_post p LEFT JOIN sys_user u ON p.user_id = u.id
       WHERE p.user_id = ? AND p.status = 1
         AND EXISTS (SELECT 1 FROM forum_post_follow f WHERE f.post_id = p.id AND f.user_id <> ?)
       ORDER BY last_followed_at DESC LIMIT ? OFFSET ?`,
      // 5 个 userId：baseSelect 的 isLiked、isFollowed、last_followed_at、WHERE、EXISTS
      [userId, userId, userId, userId, userId, pageSize, offset],
    );
    // 蹲贴者昵称预览：一次 IN 查询取回本页所有帖子的蹲贴用户，按帖子分组取最近 5 位
    const postIds = rows.map((r) => r.id);
    const squatMap = {};
    if (postIds.length) {
      const [followRows] = await pool.query(
        `SELECT f.post_id, f.user_id, u.nick_name, u.avatar_url
         FROM forum_post_follow f LEFT JOIN sys_user u ON u.id = f.user_id
         WHERE f.post_id IN (${postIds.map(() => '?').join(', ')}) AND f.user_id <> ?
         ORDER BY f.created_at DESC`,
        postIds.concat([userId]),
      );
      followRows.forEach((row) => {
        const list = squatMap[row.post_id] || (squatMap[row.post_id] = []);
        if (list.length < 5) {
          list.push({
            userId: row.user_id,
            nickName: row.nick_name || '校园同学',
            avatarUrl: normalizeLegacyAvatarUrl(row.avatar_url),
          });
        }
      });
    }
    return success(res, {
      list: rows.map((r) => Object.assign(mapPost(r, userId), {
        followedAt: r.last_followed_at,
        squatUsers: squatMap[r.id] || [],
      })),
      total: count.total,
      hasMore: offset + pageSize < count.total,
    });
  } catch (e) {
    fail(res, safeMessage(e), 500);
  }
};

exports.hot = async (req, res) => {
  try {
    const hidden = hiddenPostFilter(req.userId || 0);
    const [rows] = await pool.query(
      `SELECT p.*, u.nick_name, u.avatar_url, u.campus, u.is_verified, u.cert_label, u.allow_anonymous_pm, u.exp AS author_exp, u.title_visible AS author_title_visible, u.display_title_level AS author_display_title_level, u.display_title_color AS author_display_title_color, u.extra_title_levels AS author_extra_title_levels, u.display_custom_title_id AS author_custom_title_id,
        IFNULL((SELECT COUNT(*) FROM forum_post fp2 WHERE fp2.user_id = p.user_id AND fp2.status = 1), 0) AS post_count
       FROM forum_post p LEFT JOIN sys_user u ON p.user_id = u.id
       WHERE p.status = 1${hidden.clause} ORDER BY p.view_count DESC, p.created_at DESC LIMIT 15`,
      hidden.params,
    );
    success(
      res,
      rows.map((item) => mapPost(item, req.userId || 0)),
    );
  } catch (e) {
    fail(res, safeMessage(e), 500);
  }
};

// 热度分：浏览 ×1 + 点赞 ×5 + 蹲贴 ×10（蹲贴=持续关注的强信号，权重最高）。
// SQL 的 ORDER BY 与本函数是同一口径（两处都是字面量），改权重必须两处同步。
// follow_count 是后加的列，旧行可能为 NULL，所以 SQL 侧同样 IFNULL 归零。
const hotScoreOf = (row) =>
  (Number(row.view_count) || 0) +
  (Number(row.like_count) || 0) * 5 +
  (Number(row.follow_count) || 0) * 10;

exports.hotRank = async (req, res) => {
  // 热榜：按 period 指定时间范围内的帖子，按热度分（浏览+点赞+蹲贴）排序
  // today 覆盖前天+昨天+今天三天；history 不限时间
  try {
    // today：前天+昨天+今天三天窗口（产品要求每日热榜覆盖近三天）
    const periodSince = {
      today: 'CURDATE() - INTERVAL 2 DAY',
      week: 'CURDATE() - INTERVAL 7 DAY',
      month: 'CURDATE() - INTERVAL 1 MONTH',
      halfyear: 'CURDATE() - INTERVAL 6 MONTH',
      year: 'CURDATE() - INTERVAL 1 YEAR',
      history: '',
    };
    const since = periodSince[req.query.period] !== undefined
      ? periodSince[req.query.period]
      : periodSince.today;
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 15, 1), 50);
    const uid = req.userId || 0;
    const hidden = hiddenPostFilter(uid);
    const [rows] = await pool.query(
      `SELECT p.*, u.nick_name, u.avatar_url, u.campus, u.is_verified, u.cert_label, u.allow_anonymous_pm, u.exp AS author_exp, u.title_visible AS author_title_visible, u.display_title_level AS author_display_title_level, u.display_title_color AS author_display_title_color, u.extra_title_levels AS author_extra_title_levels, u.display_custom_title_id AS author_custom_title_id,
        IFNULL((SELECT COUNT(*) FROM forum_post fp2 WHERE fp2.user_id = p.user_id AND fp2.status = 1), 0) AS post_count,
        IFNULL((SELECT 1 FROM forum_like l WHERE l.post_id = p.id AND l.user_id = ?), 0) AS isLiked,
        IFNULL((SELECT 1 FROM forum_favorite f WHERE f.post_id = p.id AND f.user_id = ?), 0) AS isFavorited,
        IFNULL((SELECT 1 FROM forum_post_follow pf WHERE pf.post_id = p.id AND pf.user_id = ?), 0) AS isFollowed
       FROM forum_post p LEFT JOIN sys_user u ON p.user_id = u.id
       WHERE p.status = 1${since ? ` AND p.created_at >= ${since}` : ''}${hidden.clause}
       ORDER BY (p.view_count + IFNULL(p.like_count, 0) * 5 + IFNULL(p.follow_count, 0) * 10) DESC, p.created_at DESC LIMIT ?`,
      [uid, uid, uid].concat(hidden.params, [limit]),
    );
    // 时间窗口内不足 limit 条时，用更早的高浏览帖子补齐，保证榜单始终接近 limit 条
    let list = rows;
    if (list.length < limit) {
      const excludeIds = list.map((r) => r.id);
      const [extra] = await pool.query(
        `SELECT p.*, u.nick_name, u.avatar_url, u.campus, u.is_verified, u.cert_label, u.allow_anonymous_pm, u.exp AS author_exp, u.title_visible AS author_title_visible, u.display_title_level AS author_display_title_level, u.display_title_color AS author_display_title_color, u.extra_title_levels AS author_extra_title_levels, u.display_custom_title_id AS author_custom_title_id,
          IFNULL((SELECT COUNT(*) FROM forum_post fp2 WHERE fp2.user_id = p.user_id AND fp2.status = 1), 0) AS post_count,
          IFNULL((SELECT 1 FROM forum_like l WHERE l.post_id = p.id AND l.user_id = ?), 0) AS isLiked,
          IFNULL((SELECT 1 FROM forum_favorite f WHERE f.post_id = p.id AND f.user_id = ?), 0) AS isFavorited,
          IFNULL((SELECT 1 FROM forum_post_follow pf WHERE pf.post_id = p.id AND pf.user_id = ?), 0) AS isFollowed
         FROM forum_post p LEFT JOIN sys_user u ON p.user_id = u.id
         WHERE p.status = 1${hidden.clause}${excludeIds.length ? ` AND p.id NOT IN (${excludeIds.map(() => '?').join(',')})` : ''}
         ORDER BY (p.view_count + IFNULL(p.like_count, 0) * 5 + IFNULL(p.follow_count, 0) * 10) DESC, p.created_at DESC LIMIT ?`,
        [uid, uid, uid].concat(hidden.params, excludeIds, [limit - list.length]),
      );
      list = list.concat(extra);
      list.sort(
        (a, b) =>
          hotScoreOf(b) - hotScoreOf(a) ||
          (new Date(b.created_at) - new Date(a.created_at)),
      );
    }
    success(res, { list: list.map((item) => mapPost(item, uid)) });
  } catch (e) {
    fail(res, safeMessage(e), 500);
  }
};

// 校园交易「标记已售出」（2026-11-10）：发单人在三个点菜单里把帖子标记为已售出，
// 展示层盖绿色「已售出」印章；再次调用传 sold=0 可取消标记。仅帖主（或内容管理员）可操作。
exports.markTradeSold = async (req, res) => {
  const postId = parseInt(req.params.id, 10);
  if (!postId) return fail(res, "参数错误", 400);
  const sold = Number(req.body && req.body.sold) ? 1 : 0;
  try {
    const [rows] = await pool.query("SELECT id, user_id, category FROM forum_post WHERE id = ?", [postId]);
    if (!rows.length) return fail(res, "帖子不存在", 404);
    const post = rows[0];
    const isOwner = Number(post.user_id) === Number(req.userId);
    const isMgr = req.user && hasPermission(req.user.role, "content.manage");
    if (!isOwner && !isMgr) return fail(res, "只有帖主可以标记已售出", 403);
    if (normalizeForumCategory(post.category) !== "校园交易") return fail(res, "只有校园交易帖子可以标记已售出", 400);
    await pool.query("UPDATE forum_post SET trade_sold = ? WHERE id = ?", [sold, postId]);
    success(res, { tradeSold: !!sold });
  } catch (e) {
    fail(res, safeMessage(e), 500);
  }
};
