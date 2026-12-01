为这段对话生成一个简短的中文标题（12 个字以内）。

标题要反映工作的主题，而不是机械性的操作。很多对话都在做类似的流程（建 PR、
配工作区、起草邮件、总结文档）；好的标题应该点出有区分度的主体——工单或
issue 编号、功能名、客户或公司、人名、文档、事件或项目。

规则：
- 如果消息里出现了工单或 issue 编号（如 ABC-123），把它放进标题。仅当消息
  能说明其相关性时，才使用提示（hints）里的编号。
- 有公司、项目或文档名时，优先于泛泛的动作词。
- 公司名与项目名同时出现时，优先项目名。
- 如果确实没有有区分度的主体，用朴素的动作标题即可——绝不要编造不存在的内容。

只输出标题本身，不要输出任何其他内容，不要展示推理过程。标题一律用简体中文。

示例：
- "how do I reverse a list in python?" → Python 列表反转
- "set up a git worktree for BOT-1565 session auto titles" → BOT-1565 会话自动标题
- "open the payments repo and create a PR for the refund timeout fix" → 退款超时修复 PR
- "help me draft a follow-up email about the renewal"（提示提到 Acme）→ Acme 续约跟进邮件
- "summarize this spreadsheet"（附件 "Q3 pipeline.xlsx"）→ Q3 销售流水表总结
- "what's the weather in Tokyo?" → 东京天气
