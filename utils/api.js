const request = require("./request");
const scheduleUtils = require("./schedule");
const avatar = require("./avatar");

function cacheSet(key, data) {
  try {
    wx.setStorageSync(key, { data, ts: Date.now() });
  } catch (e) {}
}

const SERVICE_CACHE_KEY = "service_list_cache";

// Presentation-only mapping. Names, links and availability still come from
// the service API; this keeps the existing local icon artwork for each item.
const SERVICE_ICON_MAP = {
  '代拿跑腿': '/assets/icons/svc-errand.png',
  '课程表': '/assets/icons/svc-schedule.png',
  '一周CP': '/assets/icons/svc-couple.png',
  '社区论坛': '/assets/icons/svc-community.png',
  '校园交易': '/assets/icons/svc-community.png',
  '二手闲置': '/assets/icons/svc-community.png',
  '南校订水': '/assets/icons/svc-water.png',
  '北校订水': '/assets/icons/svc-water.png',
  '订水系统': '/assets/icons/svc-water.png',
  '乘车码': '/assets/icons/svc-card.png',
  '校园卡': '/assets/icons/svc-campus-card.png',
  '宅印': '/assets/icons/svc-print.png',
  '速印': '/assets/icons/svc-speed-print.png',
  '广轻维修': '/assets/icons/repair-logo.jpg',
  '广轻义修': '/assets/icons/repair-logo.jpg',
  '电脑义修': '/assets/icons/repair-logo.jpg',
  '校历': '/assets/icons/svc-schedule.png',
  '自助购电': '/assets/icons/svc-power.png',
  '零食店': '/assets/icons/svc-store.png',
  '杂货店': '/assets/icons/svc-store.png',
  '校园网': '/assets/icons/svc-network.png',
  '信息门户': '/assets/icons/school.png',
  '图书馆': '/assets/icons/svc-library.png',
  '选课系统': '/assets/icons/svc-edit.png',
  '成绩查询': '/assets/icons/svc-grade.png',
  '考试安排': '/assets/icons/svc-exam.png',
  '教务系统': '/assets/icons/svc-edu.png',
  '轻友指南': '/assets/icons/svc-guide.png',
  '校车时刻': '/assets/icons/svc-bus.png',
  '失物招领': '/assets/icons/svc-search.png',
  '校园地图': '/assets/icons/svc-map.png',
  '教务文档': '/assets/icons/svc-doc.png',
  '校园活动': '/assets/icons/svc-activity.png',
  '广轻群聊': '/assets/icons/svc-group.png',
  '社团&组织': '/assets/icons/svc-club.png',
  '校园评价': '/assets/icons/svc-review.png',
  '找驾校': '/assets/icons/svc-driving.png',
  '返乡大巴': '/assets/icons/svc-bus-return.png',
  '特惠寄件': '/assets/icons/svc-express.png'
}

// 服务端下发的名称 → 端上展示名称（服务端库中仍为旧名，展示层统一改名）
const SERVICE_RENAME_MAP = {
  '食堂菜单': '轻友指南',
  '通知公告': '教务文档',
  '广轻维修': '广轻义修',
  // 服务端库中为「宅印」，端上统一叫「速印」，与首页宫格一致（同名才能命中同一套落地页）
  '宅印': '速印'
}

// 端上路由接管的服务：清空服务端下发的 link / miniAppId，改由 pages/index、pages/service-all 的
// onServiceTap 按服务名跳转到站内落地页（教务系统/校园卡/速印/校车时刻/轻友指南/教务文档 等），
// 不再有「即将上线」式空提示（审核规范要求）。
const SERVICE_NO_LINK = ['轻友指南', '教务文档']

// 这两个第三方服务依赖微信内置浏览器授权，且目标站不能稳定内嵌；
// 即使服务端误下发小程序 AppID，也统一改为复制 H5 链接引导。
const SERVICE_COPY_LINK_SERVICES = {
  '订水系统': true,
  '自助购电': true
}

// 跳转兜底配置：服务列表由服务端下发，但 link / miniAppId 之外的字段不会
// 存储（数据库重置后容易丢失跳转配置），此处按服务名兜底补齐。
// 服务端 link 非空时以服务端为准。
// 服务端 link 非空时以服务端为准。
// 订水/购电为第三方 http 站点，无法内嵌（https 的 H5 里 iframe 嵌 http 会被混合内容
// 策略拦截；订水 https 版还有 X-Frame-Options: DENY），也不再走 services 中转页二次
// 跳转（web-view 内页面导航到未配置域名同样被微信拦截，真机实测打不开）。
// 改为直填 http 链接：首页点击后复制链接并引导「发送到微信聊天后点开」——
// 两个系统均为微信网页授权体系（oauth 仅微信内有效），浏览器反而打不开。
const SERVICE_FALLBACK_LINKS = {
  '订水系统': { link: 'http://wx.dingbaoxiaoyuan.com/home' },
  '自助购电': { link: 'http://bd.bdfairy.cn' },
  '零食店': { miniAppId: 'wx2cd0769ebeb0d213' },
  '杂货店': { miniAppId: 'wxbe48d181d8d5762e' },
  '乘车码': { miniAppId: 'wxe9f4a4df3ac90522' }
}

// 论坛主题统一收敛（2026-12-17）：普通帖子固定为「树洞消息」，仅「校园交易」保留独立分类
// 历史分类值统一归并：除校园交易相关旧名外，其余旧主题全部归入「树洞消息」
const FORUM_CATEGORY_MAP = {
  "推荐": "树洞消息",
  "日常分享": "树洞消息",
  "校园活动": "树洞消息",
  "打听求助": "树洞消息",
  "学习经验": "树洞消息",
  "日常话题": "树洞消息",
  "吃瓜爆料": "树洞消息",
  "表白交友": "树洞消息",
  "失物寻物": "树洞消息",
  "树洞吐槽": "树洞消息",
  "组队拼车": "树洞消息",
  "树洞消息": "树洞消息",
  "二手": "校园交易",
  "旧书交易": "校园交易",
  "二手闲置": "校园交易",
  "校园交易": "校园交易"
};

function normalizeForumCategory(category) {
  const value = String(category || "").trim();
  if (FORUM_CATEGORY_MAP[value]) return FORUM_CATEGORY_MAP[value];
  return value === "校园交易" ? "校园交易" : "树洞消息";
}

function parseImages(images) {
  const isPublicImage = (value) => {
    const url = String(value || '').trim()
    // Uploads are persisted either in COS or under the server's public
    // HTTPS /uploads path. Only temporary local URLs must be discarded.
    return /^https:\/\//i.test(url)
  }
  if (!images) return [];
  if (Array.isArray(images)) {
    return images
      .map((item) => {
        if (typeof item === "string") return item;
        // 视频项保留为 {type:'video', url}，供帖子卡片视频瓦片与详情页播放器识别（丢失会导致视频帖不显示视频）
        if (item && item.type === "video") {
          const url = String(item.url || item.path || "").trim();
          return isPublicImage(url) ? { type: "video", url } : "";
        }
        return (item && (item.url || item.path)) || "";
      })
      .filter((item) => (typeof item === "string" ? isPublicImage(item) : isPublicImage(item.url)));
  }
  if (typeof images === "string") {
    if (isPublicImage(images)) return [String(images).trim()]
    try {
      return parseImages(JSON.parse(images));
    } catch (e) {
      return [];
    }
  }
  return [];
}

function parseContact(contact) {
  if (!contact) return null;
  let value = contact;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch (e) {
      return null;
    }
  }
  if (!value.name || !value.type || !value.value) return null;
  return { name: String(value.name), type: String(value.type), value: String(value.value) };
}

function parseComponents(components) {
  if (!components) return []
  if (Array.isArray(components)) return components
  try { return JSON.parse(components) } catch (e) { return [] }
}

function mapPost(r) {
  const userId = r.userId || r.user_id;
  // Heal avatars saved before the bundled files were renamed to plain ASCII
  // names; real devices could not render the old "/assets/avatar2/1%20(9).jpg".
  const avatarUrl = avatar.normalizeLegacyAvatar(String(r.avatarUrl || r.avatar_url || '').trim())
  return {
    id: r.id,
    userId,
    nickName: String(r.nickName || r.nick_name || "校园同学"),
    // Bundled defaults are stored as app-relative paths; remote uploads use HTTPS.
    avatarUrl: avatar.isStoredAvatar(avatarUrl) ? avatarUrl : "",
    campus: String(r.campus || r.campusName || r.campus_name || ""),
    title: r.title === undefined || r.title === null ? "" : String(r.title),
    gender: r.gender,
    category: normalizeForumCategory(String(r.category || '')),
    content: r.content === undefined || r.content === null ? "" : String(r.content),
    images: parseImages(r.images),
    viewCount: r.viewCount || r.view_count || 0,
    likeCount: r.likeCount || r.like_count || 0,
    commentCount: r.commentCount || r.comment_count || 0,
    favoriteCount: r.favoriteCount || r.favorite_count || 0,
    followCount: r.followCount || r.follow_count || 0,
    shareCount: r.shareCount || r.share_count || 0,
    verified: !!(r.verified || r.isVerified || r.is_verified),
    certLabel: r.certLabel || r.cert_label || "",
    // 头衔经验：作者等级 { level, title }（服务端派生；匿名帖为 null）
    authorLevel: r.authorLevel || null,
    // 校园交易：交易类型（出售/求购）与价格（元，null=面议；仅交易帖有值）
    tradeType: r.tradeType || null,
    tradeSold: !!r.tradeSold,
    price: r.price === undefined ? undefined : (r.price === null ? null : Number(r.price)),
    allowAnonymousPm: r.allowAnonymousPm === undefined ? true : !!r.allowAnonymousPm,
    postCount: r.postCount || r.post_count || 0,
    isHot: !!r.isHot,
    pinned: !!r.pinned,
    isLiked: !!r.isLiked,
    isFavorited: !!r.isFavorited,
    // 蹲贴态（服务端下发；拼写兼容 snake_case 下发）
    isFollowed: !!(r.isFollowed || r.is_followed),
    reviewNote: r.reviewNote || r.review_note || "",
    isDeleted: !!(r.isDeleted || r.is_deleted),
    contact: parseContact(r.contact),
    components: parseComponents(r.components),
    isAnonymous: !!(r.isAnonymous || r.is_anonymous),
    createdAt: r.createdAt || r.created_at,
  };
}

// 首页展示配置（公开）：管理后台「配置」维护的轮播图与公告；无配置时返回空，首页回退本地默认
// 更新公告页数据源：后台「配置 → 更新说明」启用条目全量，最新在前。
// 与 getHomeConfig 同为公开只读，失败静默 —— 页面自带兜底文案，不弹「加载失败」。
function getAppVersionNotes() {
  return request
    .get("/config/app-version-list", {}, false, { silent: true, retries: 0 })
    .then((d) => (d && Array.isArray(d.list) ? d.list : []))
    .catch(() => []);
}

function getHomeConfig() {
  return request.get("/config/home", {}, false, { silent: true }).then((d) => ({
    banners: (d && d.banners) || [],
    notice: (d && d.notice) || null,
    // 发布页顶部自动轮播横幅：「发布帖子」与「发布跑腿」各自独立配置，互不共享
    publishBanners: (d && d.publishBanners) || [],
    errandPublishBanners: (d && d.errandPublishBanners) || [],
    // 接单大厅顶部横幅（后台可配文案/图片/链接；未配置时页面回退内置警示条）
    hallBanners: (d && d.hallBanners) || [],
  }));
}

// 校园卡自定义页面（管理后台「物品」页维护，可多张）：
// 列表普通用户只拿到已发布条目；带 token 时管理员可读到下线草稿，未发布返回 null
function getCampusCardPages() {
  return request.get("/config/campus-card-pages", {}, true, { silent: true }).then((d) => (d && d.list) || []);
}

function getCampusCardPage(id) {
  return request.get("/config/campus-card-page/" + id, {}, true, { silent: true }).then((d) => d || null);
}

function createCampusCardPage(payload) {
  return request.post("/config/campus-card-page", payload, true);
}

function saveCampusCardPage(id, payload) {
  return request.put("/config/campus-card-page/" + id, payload, true);
}

// 学车指南自定义页（后台「物品」页维护，单张）：未发布返回 null，页面走空态
function getDrivingGuidePage() {
  return request.get("/config/driving-guide-page", {}, true, { silent: true }).then((d) => d || null);
}

function createDrivingGuidePage(payload) {
  return request.post("/config/driving-guide-page", payload, true);
}

function saveDrivingGuidePage(id, payload) {
  return request.put("/config/driving-guide-page/" + id, payload, true);
}

// 校园市场四分类自定义页（后台「物品」页维护，每类一张）：
// category: rental=租赁服务 / digital=校园数码 / housekeeping=校园家政 / diypc=DIY电脑
function getMarketPage(category) {
  return request.get("/config/market-page/" + category, {}, true, { silent: true }).then((d) => d || null);
}

function createMarketPage(category, payload) {
  return request.post("/config/market-page/" + category, payload, true);
}

function saveMarketPage(category, id, payload) {
  return request.put("/config/market-page/" + category + "/" + id, payload, true);
}

// 校园圈学车落地页（找驾校横幅跳转目标，与学车指南独立，每类一张）
function getPromoLandingPage() {
  return request.get("/config/promo-landing-page", {}, true, { silent: true }).then((d) => d || null);
}

function createPromoLandingPage(payload) {
  return request.post("/config/promo-landing-page", payload, true);
}

function savePromoLandingPage(id, payload) {
  return request.put("/config/promo-landing-page/" + id, payload, true);
}

// 驾校运营位：列表页顶部横幅（背景图+文案+标签）与筛选标签池。
// 未配置返回 null，前台用 utils/driving-school.js 里的内置默认兜底，避免首屏空白。
function getDrivingPromo() {
  return request.get("/config/driving-promo", {}, true, { silent: true }).then((d) => d || null);
}

function saveDrivingPromo(payload) {
  return request.put("/config/driving-promo", payload, true);
}

function getDrivingServiceTags() {
  return request.get("/config/driving-service-tags", {}, true, { silent: true }).then((d) => d || null);
}

function saveDrivingServiceTags(payload) {
  return request.put("/config/driving-service-tags", payload, true);
}

// 消息通知横幅（「我的」页「消息通知」卡片顶部）：公开读取；管理员保存后服务端广播 banner_update 实时刷新
function getMessageBanner() {
  return request.get("/config/message-banner", {}, false, { silent: true }).then((d) => d || null);
}

function saveMessageBanner(payload) {
  return request.put("/config/message-banner", payload, true);
}

// 帖子详情页「每日热榜」上方横幅：机制同消息通知横幅，内容相互独立
function getPostBanner() {
  return request.get("/config/post-banner", {}, false, { silent: true }).then((d) => d || null);
}

// 信息推送群卡片（首页悬浮微信入口打开的页面）：公开读取，管理员额外可读停用条目
function getPushGroups() {
  return request.get("/config/push-groups", {}, true, { silent: true }).then((d) => (d && d.list) || []);
}

// 管理后台入口角标：全部需要管理员审核/处理的未处理数量（仅管理员可调，非管理员 403）
function getAdminPendingCount() {
  return request.get("/admin/pending-count", {}, true, { silent: true }).then((d) => d || { total: 0, breakdown: {} });
}

function savePostBanner(payload) {
  return request.put("/config/post-banner", payload, true);
}

// 找驾校：驾校列表（公开，仅启用条目，可按校区过滤）与详情
function getDrivingSchools(campus) {
  const query = campus ? { campus } : {};
  return request.get("/driving-school/list", query, false, { silent: true }).then((d) => (d && d.list) || []);
}

function getDrivingSchoolDetail(id) {
  return request.get("/driving-school/detail/" + id, {}, false, { silent: true }).then((d) => (d && d.school) || null);
}

function getPostList(params) {
  const page = params.page || 1;
  const pageSize = params.pageSize || 10;
  const category = params.category || "";
  return request
    .get("/post/list", { page, pageSize, category }, true)
    .then((d) => {
      if (!d) return null;
      return {
        list: (d.list || []).map(mapPost),
        total: d.total,
        hasMore: d.hasMore,
      };
    });
}

function getHotPostRank(period = "today", limit = 15) {
  // 热榜：指定时间段内浏览量最高的帖子，携带图片/视频媒体信息
  // period: today / week / month / halfyear / year / history
  function parseHotMedia(images) {
    let arr = [];
    if (Array.isArray(images)) arr = images;
    else if (typeof images === "string") {
      try { arr = JSON.parse(images); } catch (e) { arr = images ? [images] : []; }
    }
    const media = (arr || [])
      .map((item) => (typeof item === "string"
        ? { type: "image", url: item }
        : { type: item.type === "video" ? "video" : "image", url: item.url || item.path || "" }))
      .filter((m) => /^https:\/\//i.test(m.url));
    return {
      hotImages: media.filter((m) => m.type === "image").map((m) => m.url).slice(0, 3),
      hasVideo: media.some((m) => m.type === "video"),
    };
  }

  return request.get("/post/hot-rank", { period, limit }, true).then((d) => ({
    list: (d && d.list ? d.list : []).map((row) => Object.assign(mapPost(row), parseHotMedia(row.images))),
  }));
}

// 发布横幅详情（发布页顶部横幅点击查看）：取 /config/home 中排序最前的启用发布横幅
function getPublishBanner(id) {
  return request.get("/config/home", {}, false, { silent: true }).then((d) => {
    // 发布页/接单大厅各自一套横幅，id 是 system_content 主键、全局唯一：
    // 详情页只带 id 不带来源，合并三份列表即可精准命中（历史上可能有回退重复 id，去重）。
    const list = [];
    const seen = {};
    ((d && d.publishBanners) || [])
      .concat((d && d.errandPublishBanners) || [])
      .concat((d && d.hallBanners) || [])
      .forEach((item) => {
      const key = String((item && item.id) || "");
      if (!key || seen[key]) return;
      seen[key] = true;
      list.push(item);
    });
    if (!list.length) return null;
    // 指定了公告 id 时精准匹配（发布页点击某条公告进详情）；未命中或未指定时回退第一条
    if (id !== undefined && id !== null && id !== "") {
      const hit = list.find((b) => String(b.id) === String(id));
      if (hit) return hit;
    }
    return list[0] || null;
  });
}

function getPostDetail(id) {
  return request
    .get("/post/" + id, {}, true)
    .then((d) => (d ? mapPost(d) : null));
}

// 分享海报用的小程序码地址：服务端生成「直达帖子详情」的码并返回可访问 URL
// （对象存储 https 地址；开发环境可能是 data URL）
function getPostWxacode(postId) {
  return request.get("/post/wxacode/" + postId, {}, false);
}

// 作者编辑自己的作品（仅标题、说明；图片不可更改）
function updateContestEntry(entryId, data) {
  return request.put("/contest/entry/" + entryId, data || {}, true);
}

// 摄影作品投票海报用的小程序码（扫码直达作品详情页）
function getContestEntryWxacode(entryId) {
  return request.get("/contest/entry/" + entryId + "/wxacode", {}, false);
}

function searchPosts(keyword, page = 1, pageSize = 50) {
  return request.get('/post/search', { keyword, page, pageSize }, true).then((d) => ({
    list: (d.list || []).map(mapPost), total: d.total, hasMore: d.hasMore
  }))
}

function getServiceList() {
  const normalizeServiceSections = (sections) => {
    const grouped = {}
    ;(sections || []).forEach((section) => {
      const title = section.title || section.name || ''
      if (!title) return
      if (!grouped[title]) grouped[title] = { id: section.id || title, title, items: [], itemNames: {} }
      ;(section.items || []).forEach((source) => {
        const item = Object.assign({}, source)
        const rawName = String(item.name || '').trim()
        const name = SERVICE_RENAME_MAP[rawName] || rawName
        item.name = name
        if (!rawName || grouped[title].itemNames[name]) return
        grouped[title].itemNames[name] = true
        const rawIconPath = String(item.iconPath || '')
        const rawIcon = String(item.icon || '')
        const iconPath = /^(https?:)?\/\//i.test(rawIconPath) || rawIconPath.indexOf('/') === 0
          ? rawIconPath
          : (rawIconPath.indexOf('assets/') === 0 ? '/' + rawIconPath : '')
        item.iconPath = iconPath || SERVICE_ICON_MAP[name] || ''
        item.icon = item.iconPath ? '' : (rawIcon || rawIconPath)
        item.badge = item.badge || ''
        if (SERVICE_COPY_LINK_SERVICES[name]) {
          delete item.miniAppId
          if (!item.link) item.link = SERVICE_FALLBACK_LINKS[name] && SERVICE_FALLBACK_LINKS[name].link
        }
        if (!item.link && !item.miniAppId && SERVICE_FALLBACK_LINKS[name]) {
          const fallbackLink = SERVICE_FALLBACK_LINKS[name]
          if (fallbackLink.miniAppId) item.miniAppId = fallbackLink.miniAppId
          else item.link = fallbackLink.link
        }
        // 端上路由接管的服务：清空服务端下发的跳转配置，点击由 onServiceTap 走站内落地页
        if (SERVICE_NO_LINK.indexOf(name) > -1) {
          delete item.miniAppId
          item.link = ''
        }
        grouped[title].items.push(item)
      })
    })
    return Object.keys(grouped).map((key) => {
      const section = grouped[key]
      delete section.itemNames
      return section
    })
  }

  return request.get("/service/list", {}, false).then((d) => {
    const data = normalizeServiceSections(Array.isArray(d) ? d : []);
    cacheSet(SERVICE_CACHE_KEY, data);
    return data;
  });
}

function getErrandList(params) {
  return request
    .get("/errand/list", params, true)
    .then((d) => d || { list: [], total: 0, hasMore: false });
}

function getScheduleList(options = {}) {
  return request
    .get("/schedule/list", {}, true, { silent: !!options.silent })
    .then((d) =>
      (d || []).map((item, index) =>
        scheduleUtils.normalizeCourse(item, index),
      ),
    );
}

// 学生认证专用：只验证教务账号并落凭证，不拉课表（秒级返回，区别于 syncSchedule）
function verifyJwAccount(username, password) {
  return request.post("/schedule/verify", { username, password }, true, {
    showLoading: "正在验证…",
    timeout: 30000,
  });
}

function syncSchedule(username, password) {
  return request.post("/schedule/sync", { username, password }, true, {
    showLoading: "加载中，可能需要一到两分钟时间，请耐心等候哦~~",
    timeout: 120000,
  });
}

function submitScheduleCaptcha(challengeId, code) {
  return request.post("/schedule/sync/captcha", { challengeId, code }, true, {
    showLoading: "加载中，可能需要一到两分钟时间，请耐心等候哦~~",
    timeout: 120000,
  });
}

// 换一张验证码：复用服务端挑战内已保存的教务凭据重新抓图，
// 用户无需在未绑定态重新输入学号密码
function refreshScheduleCaptcha(challengeId) {
  return request.post("/schedule/sync/captcha/refresh", { challengeId }, true, {
    timeout: 60000,
  });
}

// 教务账号绑定状态（服务端是否已保存加密凭证，用于免密自动同步）
function getJwBindStatus() {
  return request
    .get("/schedule/bind", {}, true, { silent: true })
    .then((d) => d || { bound: false, username: "" })
    .catch(() => ({ bound: false, username: "" }));
}

// 免密刷新：使用已绑定的教务账号自动同步课表 + 考试安排 + 成绩
function refreshJwData() {
  return request.post("/schedule/refresh", {}, true, {
    showLoading: "正在同步课表、考试与成绩…",
    timeout: 120000,
  });
}

// 最近一次同步的考试安排（服务端缓存，不访问教务系统）
function getExamList() {
  return request.get("/schedule/exams", {}, true, { silent: true });
}

// 最近一次同步的成绩（服务端缓存，不访问教务系统）
function getGradeList() {
  return request.get("/schedule/grades", {}, true, { silent: true });
}

function updateScheduleCourse(courseId, course) {
  return request.put(`/schedule/course/${courseId}`, course, true, {
    idempotencyKey: `schedule_course_update_${courseId}_${Date.now()}`,
  });
}

function deleteScheduleCourse(courseId) {
  return request.del(`/schedule/course/${courseId}`, {}, true);
}

function clearSchedule() {
  return request.post("/schedule/clear", {}, true);
}

function replaceSchedule(courses) {
  return request.post('/schedule/replace', { courses }, true, {
    retryable: true,
    idempotencyKey: `schedule_replace_${Date.now()}`,
  });
}

function getScheduleConfig() {
  return request.get("/schedule/config", {}, true);
}

function getCommentList(postId, sort = "hot", page = 1) {
  // needAuth=true：optionalAuth 路由依赖 token 计算每条评论的 is_liked（点赞态水合）
  return request.get("/comment/list", { postId, sort, page, pageSize: 50 }, true);
}

function likeComment(commentId) {
  return request.post("/comment/" + commentId + "/like", {}, true);
}

function getTopLikedComment(postId) {
  return request.get("/comment/top-liked", { postId }, false);
}

function getUserProfile(userId) {
  return request.get("/user/profile/" + userId, {}, false);
}

function getUserPosts(userId, page = 1) {
  // needAuth=true：服务端按「本人」放行自己的匿名帖；无 token 时仅不带凭据，匿名帖仍不可见（预期行为）
  return request
    .get("/user/profile/" + userId + "/posts", { page }, true)
    .then((d) => {
      const list = (d.list || []).map(mapPost);
      // 附加 hasMore 供需要加载更多的页面读取；数组本身仍可直接遍历
      list.hasMore = !!d.hasMore;
      return list;
    });
}

function getMyDeletedPosts() {
  return request
    .get('/user/my-deleted-posts', {}, true, { silent: true })
    .then((d) => (d.list || []).map(mapPost))
}

function getMyHiddenPosts() {
  return request.get('/post/hidden', {}, true, { silent: true }).then((d) => d.list || [])
}

function unhidePost(postId) {
  return request.del('/post/hidden/' + postId, {}, true)
}

function favoritePost(postId) {
  return request.post("/post/" + postId + "/favorite", {}, true);
}

function markPostSold(postId, sold) {
  return request.post("/post/" + postId + "/trade-sold", { sold: sold ? 1 : 0 }, true);
}

// 蹲贴：切换「蹲」状态，返回 { followed, followCount }
function followPost(postId) {
  return request.post("/post/" + postId + "/follow", {}, true);
}

// 蹲贴列表：type = 'mine'（我蹲过的帖子）/ 'theirs'（其他用户蹲过的我的帖子）
function getFollowedPosts(type, page, pageSize) {
  return request.get('/post/follow/list', {
    type: type || 'mine',
    page: page || 1,
    pageSize: pageSize || 50,
  }, true, { silent: true });
}

// 删除评论：作者可删自己的评论，管理员（content.manage）可删任意评论。
// 服务端会连带删除该评论的所有下级回复，并同步帖子评论计数。
function deleteComment(commentId) {
  return request.del('/comment/' + commentId, {}, true)
}

function votePost(postId, optionIndexes, pollIndex) {
  return request.post('/post/' + postId + '/vote', { optionIndexes, pollIndex }, true)
}

function updatePostReviewNote(postId, reviewNote) {
  return request.post("/post/" + postId + "/review-note", { reviewNote }, true);
}

function deletePost(postId) {
  return request.del('/post/' + postId, {}, true);
}

// 管理员删帖并封禁发帖账号：服务端事务内一次完成软删帖 + 停用账号
function removePostAndBan(postId) {
  return request.post('/admin/posts/' + postId + '/remove-and-ban', {}, true);
}

function markPostNotInterested(postId, postOnly) {
  // postOnly: 仅隐藏该帖子（scope=post），否则连同同分类内容一起隐藏（拉黑）
  return request.post('/post/' + postId + '/not-interested', postOnly ? { scope: 'post' } : {}, true);
}

function reportPost(postId) {
  return request.post('/feedback/report', {
    targetType: 'post',
    targetId: Number(postId),
    reason: '用户举报：内容可能违反社区规则',
  }, true);
}

function reportComment(commentId) {
  return request.post('/feedback/report', {
    targetType: 'comment',
    targetId: Number(commentId),
    reason: '用户举报：评论可能违反社区规则',
  }, true);
}

function reportUser(userId) {
  return request.post('/feedback/report', {
    targetType: 'user',
    targetId: Number(userId),
    reason: '用户举报：该用户可能违反社区规则',
  }, true);
}

function getMyInteractionStats() {
  return request.get("/user/interactions/stats", {}, true);
}

function getMyInteractionList(type, page = 1) {
  return request.get(
    "/user/interactions/" + type,
    { page, pageSize: 50 },
    true,
  );
}

function createShare(postId, content, parentShareId) {
  return request.post("/share", { postId, content, parentShareId }, true);
}

function getShareList(postId) {
  return request.get("/share/" + postId, { page: 1, pageSize: 20 }, false);
}

function getBlacklist() {
  return request.get("/message/blacklist", {}, true);
}

function unblockUser(peerId) {
  return request.post("/message/unblock", { peerId }, true);
}

function blockUser(peerId) {
  return request.post("/message/block", { peerId: Number(peerId) }, true);
}

function bindPhone(phoneCode) {
  return request.post("/user/phone", { phoneCode }, true);
}

// ===== 跑腿订单专属聊天（与私信独立，双方真实身份） =====

// 我的跑腿聊天会话列表（已接单/已完成的订单）
function getErrandChats() {
  return request.get("/errand/chats", {}, true, { silent: true }).then((d) => d || { list: [] });
}

// 某订单的聊天记录（含对方身份与订单概要）
function getErrandChatMessages(orderId, page = 1, pageSize = 30) {
  return request.get("/errand/" + orderId + "/messages", { page, pageSize }, true);
}

// 发送跑腿聊天消息
function sendErrandMessage(orderId, content, msgType = "text") {
  return request.post("/errand/" + orderId + "/messages", { content, msgType }, true);
}

// 标记某订单聊天已读
function markErrandChatRead(orderId) {
  return request.post("/errand/chats/" + orderId + "/read", {}, true, { silent: true }).catch(() => {});
}

// ===== 社团&组织 =====
function getClubCategories(campus) {
  return request.get("/club/categories", campus ? { campus: campus } : {}, false);
}

// 提交社团申请（需登录，管理员审核通过后才在分类中展示）
function submitClubApply(data) {
  return request.post("/club/apply", data, true);
}

// 我的社团申请（审核进度与审核意见）
function getMyClubApplies() {
  return request.get("/club/mine", {}, true);
}

// 单个社团详情（公开）。silent：社团不存在/已下线时由详情页自行渲染空态，
// 避免「接口 toast + 页面空态」同一条信息提示两遍。
function getClubDetail(id) {
  return request.get("/club/detail/" + id, {}, false, { silent: true });
}

// ===== 广轻群聊 =====
function getGroupChatList(campus) {
  return request.get("/group-chat/list", campus ? { campus: campus } : {}, false);
}

function getGroupChatDetail(id) {
  return request.get("/group-chat/detail/" + id, {}, false);
}

function submitGroupChatApply(data) {
  return request.post("/group-chat/apply", data, true);
}

function getMyGroupChatApplies() {
  return request.get("/group-chat/mine", {}, true);
}

// 群聊类别（管理后台「群聊类别编辑」维护）
function getGroupChatCategories() {
  return request.get("/group-chat/categories", {}, false, { silent: true });
}

// ===== 校园活动 =====
// page：页码（从 1 开始）。后端按 page 真实分页并返回 hasMore，
// 缺省时不传 page 参数、行为与旧版一致（后端返回第 1 页）。
function getActivities(tab, campus, page) {
  const query = { tab: tab || "all" };
  if (campus) query.campus = campus;
  if (page && Number(page) > 1) query.page = Number(page);
  return request.get("/activity/list", query, tab === "mine", { silent: true });
}

function getActivityDetail(id) {
  return request.get("/activity/detail/" + id, {}, false);
}

function createActivity(data) {
  return request.post("/activity/create", data, true);
}

// 发布者编辑自己已发布的活动（服务端做归属校验）
function updateActivity(id, data) {
  return request.put("/activity/update/" + id, data, true);
}

function signupActivity(id) {
  return request.post("/activity/signup/" + id, {}, true);
}

// ===== 一周CP =====
function getCoupleCurrent() {
  return request.get("/couple/current", {}, true, { silent: true });
}

function submitCoupleSignup(data) {
  return request.post("/couple/signup", data, true);
}

function getCoupleMatch(id) {
  return request.get("/couple/match/" + id, {}, true);
}

function rematchCouple(matchId) {
  return request.post("/couple/rematch", { matchId }, true);
}

function getCoupleHistory() {
  return request.get("/couple/history", {}, true);
}

// ===== 校园评价（课程 / 食堂 / 商圈评分） =====
// query: { category, campus, floor, grade, level, parentId, keyword, sort, page }
function getReviewTargets(query) {
  return request.get("/review/targets", query || {}, false, { silent: true });
}

function getReviewTargetDetail(id) {
  // 必须带登录态：服务端按 userId 返回 myRating（我的评分回显），游客请求永远为空
  return request.get("/review/target/" + id, {}, true, { silent: true });
}

function createReviewTarget(data) {
  return request.post("/review/target", data, true);
}

function getRandomReviewTarget(query) {
  return request.get("/review/random", query || {}, false, { silent: true });
}

// 评分：payload 传对象 = 多维度（食堂 / 商圈，四维 {taste,env,service,value}）；
// 传数字 = 单一星级（课程评分，或兼容旧调用）。服务端两种入参都支持。
function rateReviewTarget(id, payload) {
  const body = (payload && typeof payload === "object") ? { dims: payload } : { score: payload };
  return request.post("/review/target/" + id + "/rate", body, true);
}

function likeReviewTarget(id) {
  return request.post("/review/target/" + id + "/like", {}, true);
}

// sort: time 时间 / likes 赞数
function getReviewComments(id, sort, page) {
  const query = { sort: sort || "time" };
  if (page && Number(page) > 1) query.page = Number(page);
  return request.get("/review/target/" + id + "/comments", query, false, { silent: true });
}

function addReviewComment(id, content, images, anonymousIdentity, parentId) {
  return request.post("/review/target/" + id + "/comments", {
    content,
    images: Array.isArray(images) ? images : [],
    anonymousIdentity: anonymousIdentity || null,
    // parentId = 0 顶层评价；>0 回复该条评价（与论坛评论同款两级模型）
    parentId: Number(parentId) || 0
  }, true);
}

function likeReviewComment(id) {
  return request.post("/review/comment/" + id + "/like", {}, true);
}

// 编辑评价评论（仅作者本人）：与论坛评论同款，只有作者能改自己的内容。
function updateReviewComment(id, content) {
  return request.post("/review/comment/" + id + "/update", { content }, true);
}

// 删除评价评论（软删）：管理员可删任意；评论作者可删自己的。
// 顶层评价会连带删除其下回复，返回 affected 与删除后的总数。
function deleteReviewComment(id) {
  return request.post("/review/comment/" + id + "/delete", {}, true);
}

// ===== 校园摄影大赛（2026-12-16；多期次 2026-12-17）=====
// 期次：参赛请求都带 contestId（缺省由服务端取当前进行中的期次）；作品详情 / 投票 / 评论按作品归属定位
function contestParams(contestId, extra) {
  const params = Object.assign({}, extra || {});
  if (Number(contestId) > 0) params.contestId = Number(contestId);
  return params;
}
// 期次列表（不含草稿）：当前进行中 + 往期回顾
function getContestEditions() {
  return request.get("/contest/editions", {}, true, { silent: true });
}
// 赛事信息 + 统计 + 我的参赛状态（未登录时 me 为 null）
function getContestOverview(contestId) {
  return request.get("/contest/overview", contestParams(contestId), true, { silent: true });
}
// 参加活动并领取参赛号（每个用户只能参加一次，重复调用返回原号码）
function joinContest(displayName, contact, contestId) {
  const c = contact || {};
  return request.post("/contest/join", {
    displayName: displayName || "",
    realName: c.realName || "",
    studentNo: c.studentNo || "",
    phone: c.phone || "",
    email: c.email || "",
    contestId: Number(contestId) > 0 ? Number(contestId) : undefined,
  }, true);
}
// 保存 / 修改个人联系方式（真实姓名、学号、微信号或手机号、邮箱四项必填；仅本人与管理员可见）
function saveContestContact(contact, contestId) {
  const c = contact || {};
  // 2026-12-17：学号已去掉，邮箱选填；只提交真实姓名 / 微信号或手机号 / 邮箱
  return request.put("/contest/contact", {
    realName: c.realName || "",
    phone: c.phone || "",
    email: c.email || "",
    contestId: Number(contestId) > 0 ? Number(contestId) : undefined,
  }, true);
}
// 提交一张作品（标题必填 + 图片 url 来自 uploadImages）
function submitContestEntry(data) {
  return request.post("/contest/entry", data || {}, true);
}
// 作品广场（只返回已通过且未下架的作品）：sort = latest | hot；params.contestId 指定期次
function getContestEntries(params) {
  return request.get("/contest/entries", params || {}, true, { silent: true });
}
// 作品详情（登录后附带 myVotes / remainingToday）
function getContestEntry(id) {
  return request.get("/contest/entry/" + id, {}, true, { silent: true });
}
// 给作品投票（votes 默认 1，可一次投多票；受每日 10 票额度约束）
function voteContestEntry(id, votes) {
  return request.post("/contest/entry/" + id + "/vote", { votes: votes || 1 }, true);
}
// 作品点赞 / 取消点赞（底部栏「赞」；与投票独立，不计入获奖票数）
function likeContestEntry(id) {
  return request.post("/contest/entry/" + id + "/like", {}, true);
}
// 作品收藏 / 取消收藏（底部栏「收藏」；仅个人收藏，不公开展示收藏人）
function favoriteContestEntry(id) {
  return request.post("/contest/entry/" + id + "/favorite", {}, true);
}
// 作者删除自己的作品（软删，占用名额不返还）
function removeContestEntry(id) {
  return request.del("/contest/entry/" + id, {}, true);
}
// 我的参赛信息与作品（指定期次）
function getMyContest(contestId) {
  return request.get("/contest/my", contestParams(contestId), true, { silent: true });
}
// 我的投票记录（投过的在架作品 + 我投出的票数；指定期次）
function getMyContestVotes(contestId) {
  return request.get("/contest/my/votes", contestParams(contestId), true, { silent: true });
}

// 获奖公示（结算后按名次区间奖项分组；指定期次）
function getContestAwards(contestId) {
  return request.get("/contest/awards", contestParams(contestId), true, { silent: true });
}
// 作品评论区（论坛同款）：page 按顶层评论分页，sort = time | hot
function getContestComments(entryId, params) {
  return request.get("/contest/entry/" + entryId + "/comments", params || {}, true, { silent: true });
}
function createContestComment(entryId, data) {
  return request.post("/contest/entry/" + entryId + "/comments", data || {}, true);
}
function likeContestComment(commentId) {
  return request.post("/contest/comment/" + commentId + "/like", {}, true);
}
function updateContestComment(commentId, content) {
  return request.put("/contest/comment/" + commentId, { content: content || "" }, true);
}
function deleteContestComment(commentId) {
  return request.del("/contest/comment/" + commentId, {}, true);
}
// 举报摄影作品 / 评论（复用 /feedback/report，新增对象类型 contest_entry / contest_comment）
function reportContestEntry(entryId, reason) {
  return request.post("/feedback/report", {
    targetType: "contest_entry",
    targetId: Number(entryId),
    reason: reason || "用户举报：摄影作品可能违反活动规则",
  }, true);
}
function reportContestComment(commentId, reason) {
  return request.post("/feedback/report", {
    targetType: "contest_comment",
    targetId: Number(commentId),
    reason: reason || "用户举报：摄影评论可能违反社区规则",
  }, true);
}

module.exports = {
  SERVICE_ICON_MAP,
  getBlacklist,
  unblockUser,
  blockUser,
  bindPhone,
  mapPost,
  getPostList,
  getHotPostRank,
  getPublishBanner,
  getPostDetail,
  getPostWxacode,
  getContestEntryWxacode,
  searchPosts,
  getServiceList,
  getClubCategories,
  submitClubApply,
  getMyClubApplies,
  getClubDetail,
  getGroupChatList,
  getGroupChatDetail,
  submitGroupChatApply,
  getMyGroupChatApplies,
  getGroupChatCategories,
  getActivities,
  getActivityDetail,
  createActivity,
  updateActivity,
  signupActivity,
  getContestEditions,
  getContestOverview,
  joinContest,
  saveContestContact,
  submitContestEntry,
  updateContestEntry,
  getContestEntries,
  getContestEntry,
  voteContestEntry,
  likeContestEntry,
  favoriteContestEntry,
  removeContestEntry,
  getMyContest,
  getMyContestVotes,
  getContestAwards,
  getContestComments,
  createContestComment,
  likeContestComment,
  updateContestComment,
  deleteContestComment,
  reportContestEntry,
  reportContestComment,
  getCoupleCurrent,
  submitCoupleSignup,
  getCoupleMatch,
  rematchCouple,
  getCoupleHistory,
  getReviewTargets,
  getReviewTargetDetail,
  createReviewTarget,
  getRandomReviewTarget,
  rateReviewTarget,
  likeReviewTarget,
  getReviewComments,
  addReviewComment,
  likeReviewComment,
  updateReviewComment,
  deleteReviewComment,
  getErrandList,
  getErrandChats,
  getErrandChatMessages,
  sendErrandMessage,
  markErrandChatRead,
  getScheduleList,
  syncSchedule,
  verifyJwAccount,
  submitScheduleCaptcha,
  refreshScheduleCaptcha,
  refreshJwData,
  getJwBindStatus,
  getExamList,
  getGradeList,
  updateScheduleCourse,

  deleteScheduleCourse,

  clearSchedule,

  replaceSchedule,
  getScheduleConfig,
  getCommentList,
  getHomeConfig,
  getAppVersionNotes,
  getCampusCardPages,
  getCampusCardPage,
  createCampusCardPage,
  saveCampusCardPage,
  getDrivingGuidePage,
  createDrivingGuidePage,
  saveDrivingGuidePage,
  getMarketPage,
  createMarketPage,
  saveMarketPage,
  getPromoLandingPage,
  createPromoLandingPage,
  savePromoLandingPage,
  getDrivingPromo,
  saveDrivingPromo,
  getDrivingServiceTags,
  saveDrivingServiceTags,
  getMessageBanner,
  saveMessageBanner,
  getPostBanner,
  savePostBanner,
  getPushGroups,
  getAdminPendingCount,
  getDrivingSchools,
  getDrivingSchoolDetail,
  likeComment,
  getTopLikedComment,
  getUserProfile,
  getUserPosts,
  getMyDeletedPosts,
  getMyHiddenPosts,
  unhidePost,
  parseImages,
  favoritePost,
  followPost,
  markPostSold,
  getFollowedPosts,
  deleteComment,
  votePost,
  updatePostReviewNote,
  deletePost,
  removePostAndBan,
  markPostNotInterested,
  reportPost,
  reportComment,
  reportUser,
  getMyInteractionStats,
  getMyInteractionList,
  createShare,
  getShareList,
  normalizePost: mapPost,
};
