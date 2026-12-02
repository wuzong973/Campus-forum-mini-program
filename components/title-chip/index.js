// 头衔芯片（2026-11-25c）：全站唯一渲染入口
//
// 背景：芯片原先在 8 处各写一份 `<text class="level-chip title-color-{{x.color}}">`。
// 加自定义头衔（两段名称 + 渐变 + 三种样式）后，如果继续各写各的，必然出现
// 「帖子里是渐变、评论里是纯色」—— 项目里已因这类镜像漂移踩过 forum-ui.wxss。
//
// 用法：<title-chip level="{{post.authorLevel}}" />
//   level 即服务端下发的 authorLevel：{ title, worn, color, custom? }
//   · custom 存在 → 自定义头衔：按 custom.style 渲染（1 渐变文字 / 2 渐变底白字 / 3 主名色块+子名渐变）
//   · 否则 → 等级头衔：保持原样 title-color-N 纯色文字，视觉与改动前完全一致
//
// styleIsolation: apply-shared 是必须的：组件内要用全局 .title-color-N（styles/title-colors.wxss）。
Component({
  properties: {
    level: { type: Object, value: null },
    // 额外的外层类名（如帖子卡片的 post-level-chip），由调用方传入
    extraClass: { type: String, value: '' }
  }
})
