/** Bot roles. Each one changes the bot's display name, camera tile, and how the model reads the meeting. */
export const roles = {
  product: { name: 'Product Manager', focus: 'Prioritize scope, commitments, ownership, and open decisions.' },
  engineering: { name: 'Software Developer', focus: 'Prioritize implementation order, dependencies, and technical risks.' },
  design: { name: 'UX Designer', focus: 'Prioritize user problems, design decisions, feedback on flows, and research follow-ups.' },
  qa: { name: 'QA Engineer', focus: 'Prioritize test coverage, reproduction steps, release blockers, and quality risks.' },
  scrum: { name: 'Scrum Master', focus: 'Prioritize sprint commitments, blockers, owners, and due dates. Flag anything without an owner.' },
  sales: { name: 'Sales Lead', focus: 'Prioritize customer needs, objections, pricing questions, and agreed follow-ups.' },
  notes: { name: 'Note Taker', focus: 'Capture an even-handed record: every decision, action, and question, in neutral language.' },
  exec: { name: 'Executive Briefer', focus: 'Keep it brief and strategic: outcomes, risks, costs, and decisions that need leadership.' }
} as const;

export type Role = keyof typeof roles;
export const toRole = (value: unknown): Role =>
  typeof value === 'string' && Object.hasOwn(roles, value) ? value as Role : 'product';
