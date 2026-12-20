-- =====================================================================
-- 校园摄影大赛（2026-12-16）
-- 前台「校园活动 → 校园摄影」作品展示页 与 管理后台「校园摄影」菜单共用以下五张表
-- 可重复执行：CREATE TABLE IF NOT EXISTS
-- =====================================================================

-- 赛事配置（默认单场，id = 1；服务端首次访问时若无记录会自动补一条默认配置）
-- 时间字段为 NULL 表示不限制；status: 1 进行中 / 0 已结束
CREATE TABLE IF NOT EXISTS `photo_contest` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `title` varchar(64) NOT NULL DEFAULT '校园摄影大赛',
  `subtitle` varchar(120) NOT NULL DEFAULT '',
  `intro` text,
  `cover_url` varchar(512) NOT NULL DEFAULT '' COMMENT '活动封面图 URL（后台可上传更换，留空用内置默认封面）',
  `entry_open_at` datetime DEFAULT NULL,
  `entry_close_at` datetime DEFAULT NULL,
  `vote_open_at` datetime DEFAULT NULL,
  `vote_close_at` datetime DEFAULT NULL,
  `next_entry_no` int(10) unsigned NOT NULL DEFAULT '1' COMMENT '下一个要分配的参赛号',
  `daily_vote_limit` tinyint(3) unsigned NOT NULL DEFAULT '10' COMMENT '每人每天可投票数',
  `max_entries_per_user` tinyint(3) unsigned NOT NULL DEFAULT '1' COMMENT '每人最多可上传的作品数（限 1 件）',
  `status` tinyint(1) NOT NULL DEFAULT '1' COMMENT '1 进行中 / 0 已结束',
  `is_draft` tinyint(1) NOT NULL DEFAULT '0' COMMENT '1 草稿（未发布，仅后台可见）',
  `archived` tinyint(1) NOT NULL DEFAULT '0' COMMENT '1 已归档（往期只读）',
  `settled_at` datetime DEFAULT NULL COMMENT '获奖结算时间（后续自动评奖用）',
  `created_at` datetime DEFAULT CURRENT_TIMESTAMP,
  `updated_at` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 参赛者：每个用户每场只能参加一次，参加即按顺序分配一个参赛号（entry_no）
CREATE TABLE IF NOT EXISTS `photo_contest_participant` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `contest_id` int(10) unsigned NOT NULL,
  `user_id` int(10) unsigned NOT NULL,
  `display_name` varchar(32) NOT NULL DEFAULT '' COMMENT '展示昵称',
  `entry_no` int(10) unsigned NOT NULL COMMENT '参赛号（从 1 起顺序分配）',
  `created_at` datetime DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_contest_user` (`contest_id`,`user_id`),
  UNIQUE KEY `uk_contest_no` (`contest_id`,`entry_no`),
  KEY `idx_participant_contest_no` (`contest_id`,`entry_no`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 参赛作品：每张图片一条独立记录（可独立投票、评论）
-- status: 1 已通过（公开，机审通过即公开）/ 2 已下架（管理员审核下架）/ 0 已删除（作者删除，仍占用 3 张额度）
CREATE TABLE IF NOT EXISTS `photo_contest_entry` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `contest_id` int(10) unsigned NOT NULL,
  `participant_id` bigint(20) unsigned NOT NULL,
  `user_id` int(10) unsigned NOT NULL,
  `entry_no` int(10) unsigned NOT NULL COMMENT '参赛号（冗余，列表展示用）',
  `title` varchar(30) NOT NULL DEFAULT '',
  `description` varchar(200) NOT NULL DEFAULT '',
  `image_url` varchar(512) NOT NULL COMMENT '封面图（图片列表第一张）',
  `images` json DEFAULT NULL COMMENT '作品图片列表（3-6 张，第一张为封面）',
  `status` tinyint(1) NOT NULL DEFAULT '1' COMMENT '1 已通过 / 2 已下架 / 0 已删除',
  `audit_note` varchar(200) NOT NULL DEFAULT '',
  `audited_by` int(10) unsigned DEFAULT NULL,
  `audited_at` datetime DEFAULT NULL,
  `vote_count` int(10) unsigned NOT NULL DEFAULT '0',
  `created_at` datetime DEFAULT CURRENT_TIMESTAMP,
  `updated_at` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_entry_contest_status_created` (`contest_id`,`status`,`created_at`),
  KEY `idx_entry_participant` (`participant_id`,`status`),
  KEY `idx_entry_user` (`user_id`,`contest_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 投票明细（只追加）：同一个人可对同一张图多次投票，受每日额度约束（每次投票/批量投票一行，votes 为该次投出的票数）
CREATE TABLE IF NOT EXISTS `photo_contest_vote` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `contest_id` int(10) unsigned NOT NULL,
  `entry_id` bigint(20) unsigned NOT NULL,
  `voter_id` int(10) unsigned NOT NULL,
  `votes` tinyint(3) unsigned NOT NULL DEFAULT '1',
  `vote_date` date NOT NULL COMMENT '投票自然日（服务器本地时区）',
  `ip` varchar(64) NOT NULL DEFAULT '',
  `created_at` datetime DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_vote_entry` (`entry_id`,`voter_id`),
  KEY `idx_vote_voter_date` (`voter_id`,`vote_date`),
  KEY `idx_vote_contest_date` (`contest_id`,`vote_date`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 每日票数额度计数（与 photo_contest_vote 同事务原子扣减；对账口径 = 按 voter_id + vote_date 汇总明细 votes）
CREATE TABLE IF NOT EXISTS `photo_contest_vote_daily` (
  `contest_id` int(10) unsigned NOT NULL DEFAULT '1' COMMENT '期次 id（多期并存时每日票额按期隔离）',
  `user_id` int(10) unsigned NOT NULL,
  `vote_date` date NOT NULL,
  `used` tinyint(3) unsigned NOT NULL DEFAULT '0',
  PRIMARY KEY (`contest_id`,`user_id`,`vote_date`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
