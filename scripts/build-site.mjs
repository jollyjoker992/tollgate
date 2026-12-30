// Assembles the site the Worker serves, in dist/:
//   /         the chat app (app/, built with Vite)
//   /admin/   the admin page (public/admin, plain files)
// and one _headers file carrying both sets of security headers.
import { execFileSync } from 'node:child_process';
import { appendFileSync, cpSync, readFileSync } from 'node:fs';

const root = new URL('..', import.meta.url).pathname;
execFileSync('npm', ['run', 'build', '-w', 'app'], { cwd: root, stdio: 'inherit' });
cpSync(`${root}public/admin`, `${root}dist/admin`, { recursive: true });
appendFileSync(`${root}dist/_headers`, `\n${readFileSync(`${root}public/_headers`, 'utf8')}`);
console.log('site assembled in dist/');
