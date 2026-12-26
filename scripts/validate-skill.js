import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const folder = path.join(root, 'skill-package', 'ai-watermark-removal-agent');
const content = await fs.readFile(path.join(folder, 'SKILL.md'), 'utf8');
const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
if (!match) throw new Error('Invalid or missing YAML frontmatter');
const name = match[1].match(/^name:\s*(.+)$/m)?.[1]?.trim();
const description = match[1].match(/^description:\s*(.+)$/m)?.[1]?.trim();
if (!name || !description) throw new Error('name and description are required');
if (!/^[a-z0-9-]+$/.test(name) || name.length > 64 || name.startsWith('-') || name.endsWith('-') || name.includes('--')) throw new Error('invalid skill name');
if (description.length > 1024 || /[<>]/.test(description)) throw new Error('invalid skill description');
if (/^\s*\[TODO:/m.test(content.slice(match[0].length))) throw new Error('unfinished TODO');
const yaml = await fs.readFile(path.join(folder, 'agents', 'openai.yaml'), 'utf8');
if (!yaml.includes(`$${name}`)) throw new Error('default_prompt must reference the skill');
console.log(`Skill is valid: ${name}`);
