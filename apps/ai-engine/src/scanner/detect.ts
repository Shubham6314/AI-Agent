import path from 'node:path';
import type { DetectedFramework, DetectedLanguage } from '@devpilot/shared-types';
import { EXTENSION_LANGUAGE_MAP, READABLE_MANIFEST_NAMES } from './constants';

export function detectLanguageFromFilename(filename: string): string | null {
  const ext = path.extname(filename).toLowerCase();
  return EXTENSION_LANGUAGE_MAP[ext] ?? null;
}

export function aggregateLanguages(fileNames: string[]): DetectedLanguage[] {
  const counts = new Map<string, number>();
  for (const name of fileNames) {
    const language = detectLanguageFromFilename(name);
    if (!language) continue;
    counts.set(language, (counts.get(language) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([name, fileCount]) => ({ name, fileCount }))
    .sort((a, b) => b.fileCount - a.fileCount || a.name.localeCompare(b.name));
}

function pushFramework(
  map: Map<string, Set<string>>,
  name: string,
  evidence: string,
): void {
  const existing = map.get(name) ?? new Set<string>();
  existing.add(evidence);
  map.set(name, existing);
}

function detectFromPackageJson(
  content: string,
  relativePath: string,
  frameworks: Map<string, Set<string>>,
): void {
  try {
    const parsed = JSON.parse(content) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
    };
    const deps = {
      ...parsed.dependencies,
      ...parsed.devDependencies,
      ...parsed.peerDependencies,
    };
    const rules: Array<[string, string[]]> = [
      ['React', ['react', 'react-dom']],
      ['Next.js', ['next']],
      ['NestJS', ['@nestjs/core', '@nestjs/common']],
      ['Vue', ['vue']],
      ['Nuxt', ['nuxt']],
      ['Angular', ['@angular/core']],
      ['Svelte', ['svelte']],
      ['Express', ['express']],
      ['Fastify', ['fastify']],
      ['Vite', ['vite']],
      ['Prisma', ['@prisma/client', 'prisma']],
      ['LangChain', ['langchain', '@langchain/core']],
      ['Electron', ['electron']],
    ];
    for (const [framework, packages] of rules) {
      for (const pkg of packages) {
        if (deps[pkg]) {
          pushFramework(frameworks, framework, `${relativePath}:${pkg}`);
        }
      }
    }
  } catch {
    // Ignore invalid package.json — still counted as a file.
  }
}

function detectFromManifestName(
  basename: string,
  relativePath: string,
  frameworks: Map<string, Set<string>>,
): void {
  const map: Record<string, string> = {
    'Cargo.toml': 'Rust (Cargo)',
    'go.mod': 'Go Modules',
    'pyproject.toml': 'Python',
    'requirements.txt': 'Python',
    Pipfile: 'Python (Pipenv)',
    Gemfile: 'Ruby (Bundler)',
    'composer.json': 'PHP (Composer)',
    'pom.xml': 'Java (Maven)',
    'build.gradle': 'Java/Kotlin (Gradle)',
    'build.gradle.kts': 'Kotlin (Gradle)',
    'angular.json': 'Angular',
    'nest-cli.json': 'NestJS',
    'astro.config.mjs': 'Astro',
    'svelte.config.js': 'Svelte',
    Dockerfile: 'Docker',
    'docker-compose.yml': 'Docker Compose',
    'docker-compose.yaml': 'Docker Compose',
  };
  const framework = map[basename];
  if (framework) {
    pushFramework(frameworks, framework, relativePath);
  }
  if (basename.startsWith('next.config.')) {
    pushFramework(frameworks, 'Next.js', relativePath);
  }
  if (basename.startsWith('nuxt.config.')) {
    pushFramework(frameworks, 'Nuxt', relativePath);
  }
  if (basename.startsWith('vite.config.')) {
    pushFramework(frameworks, 'Vite', relativePath);
  }
}

export function shouldReadManifest(basename: string): boolean {
  return READABLE_MANIFEST_NAMES.has(basename);
}

export function detectFrameworksFromManifest(
  basename: string,
  relativePath: string,
  content: string | null,
  frameworks: Map<string, Set<string>>,
): void {
  detectFromManifestName(basename, relativePath, frameworks);
  if (basename === 'package.json' && content) {
    detectFromPackageJson(content, relativePath, frameworks);
  }
}

export function frameworksFromMap(map: Map<string, Set<string>>): DetectedFramework[] {
  return [...map.entries()]
    .map(([name, evidence]) => ({ name, evidence: [...evidence].sort() }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
