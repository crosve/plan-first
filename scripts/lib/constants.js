'use strict';
/** Fixed values shared across the lock: the phrases, required plan sections and tool groups. */


const PHRASES = {
  'approve plan': 'approvePlan',
  'quick fix': 'quickFix',
  'allow risky step': 'allowRisky',
  'approve push': 'approvePush',
  'cancel plan': 'cancelPlan',
};

const REQUIRED_SECTIONS = [
  'What you will get',
  'Who can do what',
  'What could go wrong',
  'Questions and answers',
  'Choices I made for you',
  'Size and parts',
  'How it works',
  'Data',
  'Security',
  'How it is tested',
  'How to undo it',
  'Done when',
  'Build steps',
];

const QUICK_FIX_MAX_FILES = 3;

const FILE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);

const SHELL_TOOLS = new Set(['Bash', 'PowerShell', 'Monitor']);

const AGENT_TOOLS = new Set(['Agent', 'Task']);

const READ_TOOLS = new Set(['Read', 'Glob', 'Grep']);

const PLAN_NAME_RE = /^\d{4}-\d{2}-\d{2}-.+\.md$/i;

const SIDECAR_RE = /\.(senior|review|notes)\.md$/i;

const PLAN_DOC_RE = /^docs\/plans\/[^/]+\.md$/i;

module.exports = {
  PHRASES,
  REQUIRED_SECTIONS,
  QUICK_FIX_MAX_FILES,
  FILE_TOOLS,
  SHELL_TOOLS,
  AGENT_TOOLS,
  READ_TOOLS,
  PLAN_NAME_RE,
  SIDECAR_RE,
  PLAN_DOC_RE,
};
