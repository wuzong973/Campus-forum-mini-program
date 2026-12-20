-- =====================================================================
-- 校园摄影大赛 · 二期（2026-12-16 晚）
--   1) 评论区表（论坛同款，含回复与点赞）+ 作品评论数
--   2) 获奖结果表 + 赛事获奖名额配置
--   3) 举报对象类型扩展（contest_entry / contest_comment）
-- 说明：已有环境的新增列 / ENUM 调整由 server/utils/migrations.js 启动时幂等补齐；
--       本文件供手工执行与新建环境核对（新库直接执行 init.sql 即可）。
-- =====================================================================

CREATE TABLE IF NOT EXISTS `photo_contest_comment` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `contest_id` int(10) unsigned NOT NULL,
  `entry_id` bigint(20) unsigned NOT NULL,
  `user_id` int(10) unsigned NOT NULL,
  `content` varchar(1000) NOT NULL,
  `images` json DEFAULT NULL COMMENT '评论配图 URL 数组（2026-12-16 晚补）',
  `anonymous_identity` json DEFAULT NULL COMMENT '分身身份（复刻帖子详情评论面板的「分身」开关）',
  `parent_id` bigint(20) unsigned NOT NULL DEFAULT '0' COMMENT '被回复的评论 id（0 = 顶层评论；可回复回复）',
  `like_count` int(10) unsigned NOT NULL DEFAULT '0',
  `status` tinyint(1) NOT NULL DEFAULT '1' COMMENT '1 正常 / 0 已删除（作者删除或管理员删除）',
  `created_at` datetime DEFAULT CURRENT_TIMESTAMP,
  `updated_at` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_contest_comment_entry` (`entry_id`,`status`,`created_at`),
  KEY `idx_contest_comment_parent` (`parent_id`,`status`),
  KEY `idx_contest_comment_user` (`user_id`,`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS `photo_contest_comment_like` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `comment_id` bigint(20) unsigned NOT NULL,
  `user_id` int(10) unsigned NOT NULL,
  `created_at` datetime DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_contest_comment_like` (`comment_id`,`user_id`),
  KEY `idx_contest_comment_like_user` (`user_id`,`comment_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 获奖结果快照：活动结算时写入；重新结算时按当前合法作品重算
-- award_level: 1 一等奖 / 2 二等奖 / 3 三等奖；rank_no 为并列同名次的竞赛名次（1,1,3…）
CREATE TABLE IF NOT EXISTS `photo_contest_award` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `contest_id` int(10) unsigned NOT NULL,
  `entry_id` bigint(20) unsigned NOT NULL,
  `participant_id` bigint(20) unsigned NOT NULL,
  `user_id` int(10) unsigned NOT NULL,
  `award_level` tinyint(3) unsigned NOT NULL COMMENT '1 一等奖 / 2 二等奖 / 3 三等奖',
  `rank_no` int(10) unsigned NOT NULL COMMENT '竞赛名次（同票并列同名次）',
  `vote_count` int(10) unsigned NOT NULL DEFAULT '0' COMMENT '结算时的票数快照',
  `notified` tinyint(1) NOT NULL DEFAULT '0' COMMENT '是否已发获奖通知',
  `created_at` datetime DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_contest_award_entry` (`contest_id`,`entry_id`),
  KEY `idx_contest_award_level` (`contest_id`,`award_level`,`rank_no`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
