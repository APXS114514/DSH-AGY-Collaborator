import React from 'react';
import { formatFilePathParts } from './ui-utils';

export type FileIconKey =
  | 'ts'
  | 'ts-test'
  | 'js'
  | 'js-test'
  | 'react-ts'
  | 'react'
  | 'brackets-yellow'
  | 'brackets-sky'
  | 'code-orange'
  | 'markdown'
  | 'node'
  | 'python'
  | 'yaml'
  | 'shell'
  | 'git'
  | 'svg'
  | 'lock'
  | 'gear'
  | 'vite'
  | 'pnpm'
  | 'proto'
  | 'license'
  | 'document';

const TS_D =
  'M3.2 9.1V7.3H11.6V9.1H8.5V17.5H6.4V9.1H3.2ZM18.5 10.2C18.5 9.8 18.3 9.5 18 9.3C17.7 9.1 17.3 9 16.8 9C16.4 9 16.1 9 15.9 9.1C15.6 9.2 15.4 9.4 15.3 9.5C15.2 9.7 15.1 9.9 15.1 10.1C15.1 10.3 15.2 10.5 15.2 10.6C15.3 10.7 15.4 10.8 15.6 10.9C15.7 11 15.9 11.1 16.1 11.2C16.3 11.3 16.5 11.3 16.7 11.4L17.6 11.6C18.1 11.7 18.5 11.8 18.9 12C19.2 12.2 19.6 12.4 19.8 12.6C20.1 12.8 20.3 13.1 20.5 13.5C20.6 13.8 20.7 14.2 20.7 14.6C20.7 15.2 20.5 15.8 20.2 16.2C19.9 16.7 19.5 17 18.9 17.3C18.3 17.5 17.6 17.6 16.7 17.6C15.9 17.6 15.2 17.5 14.6 17.3C14 17 13.5 16.6 13.2 16.1C12.8 15.7 12.7 15 12.6 14.3H14.7C14.8 14.6 14.8 14.9 15 15.2C15.2 15.4 15.4 15.6 15.7 15.7C16 15.8 16.4 15.8 16.7 15.8C17.1 15.8 17.4 15.8 17.7 15.7C17.9 15.6 18.2 15.4 18.3 15.2C18.5 15 18.5 14.8 18.5 14.6C18.5 14.4 18.5 14.2 18.3 14C18.2 13.9 18 13.7 17.7 13.6C17.5 13.5 17.2 13.4 16.8 13.3L15.7 13C14.8 12.8 14.2 12.5 13.7 12.1C13.2 11.6 12.9 11 12.9 10.3C12.9 9.6 13.1 9.1 13.4 8.6C13.7 8.2 14.2 7.8 14.8 7.6C15.4 7.3 16 7.2 16.8 7.2C17.5 7.2 18.2 7.3 18.8 7.6C19.3 7.8 19.8 8.2 20.1 8.6C20.4 9.1 20.6 9.6 20.6 10.2H18.5Z';
const JS_D =
  'M8.4 7.3H10.5V14.4C10.5 15.1 10.4 15.6 10.1 16.1C9.8 16.6 9.4 17 8.8 17.2C8.3 17.5 7.7 17.6 7 17.6C6.4 17.6 5.9 17.5 5.4 17.3C4.9 17.1 4.5 16.8 4.2 16.3C3.9 15.9 3.7 15.3 3.7 14.6H5.9C5.9 14.9 6 15.1 6.1 15.3C6.2 15.5 6.3 15.7 6.5 15.8C6.7 15.9 6.9 15.9 7.1 15.9C7.4 15.9 7.6 15.9 7.8 15.7C8 15.6 8.1 15.5 8.2 15.2C8.3 15 8.4 14.7 8.4 14.4V7.3ZM17.8 10.2C17.8 9.8 17.6 9.5 17.3 9.3C17 9.1 16.6 9 16.1 9C15.7 9 15.4 9 15.2 9.1C14.9 9.2 14.8 9.4 14.6 9.5C14.5 9.7 14.4 9.9 14.4 10.1C14.4 10.3 14.5 10.5 14.6 10.6C14.6 10.7 14.8 10.8 14.9 10.9C15.1 11 15.2 11.1 15.4 11.2C15.6 11.3 15.8 11.3 16 11.4L17 11.6C17.4 11.7 17.8 11.8 18.2 12C18.6 12.2 18.9 12.4 19.2 12.6C19.4 12.8 19.6 13.1 19.8 13.5C19.9 13.8 20 14.2 20 14.6C20 15.2 19.9 15.8 19.5 16.2C19.2 16.7 18.8 17 18.2 17.3C17.6 17.5 16.9 17.6 16.1 17.6C15.2 17.6 14.5 17.5 13.9 17.3C13.3 17 12.8 16.6 12.5 16.1C12.2 15.7 12 15 12 14.3H14C14.1 14.6 14.2 14.9 14.3 15.2C14.5 15.4 14.7 15.6 15 15.7C15.3 15.8 15.7 15.8 16 15.8C16.4 15.8 16.7 15.8 17 15.7C17.3 15.6 17.5 15.4 17.6 15.2C17.8 15 17.8 14.8 17.8 14.6C17.8 14.4 17.8 14.2 17.6 14C17.5 13.9 17.3 13.7 17.1 13.6C16.8 13.5 16.5 13.4 16.1 13.3L15 13C14.1 12.8 13.5 12.5 13 12.1C12.5 11.6 12.2 11 12.2 10.3C12.2 9.6 12.4 9.1 12.7 8.6C13.1 8.2 13.5 7.8 14.1 7.6C14.7 7.3 15.3 7.2 16.1 7.2C16.8 7.2 17.5 7.3 18.1 7.6C18.6 7.8 19.1 8.2 19.4 8.6C19.7 9.1 19.9 9.6 19.9 10.2H17.8Z';
const BRACKETS_D =
  'M4.8 6.7C4.8 5.2 6 4 7.4 4C7.9 4 8.3 4.4 8.3 4.9C8.3 5.4 7.9 5.8 7.4 5.8C7 5.8 6.6 6.2 6.6 6.7V10.2C6.6 10.9 6.3 11.5 5.8 12C6.3 12.5 6.6 13.1 6.6 13.8V17.3C6.6 17.8 7 18.2 7.4 18.2C7.9 18.2 8.3 18.6 8.3 19.1C8.3 19.6 7.9 20 7.4 20C6 20 4.8 18.8 4.8 17.3V13.8C4.8 13.4 4.5 13.1 4.1 13L3.7 12.9C3.3 12.8 3 12.4 3 12C3 11.6 3.3 11.2 3.7 11.1L4.1 11C4.5 10.9 4.8 10.6 4.8 10.2V6.7ZM19 6.7C19 5.2 17.8 4 16.3 4C15.8 4 15.4 4.4 15.4 4.9C15.4 5.4 15.8 5.8 16.3 5.8C16.8 5.8 17.2 6.2 17.2 6.7V10.2C17.2 10.9 17.5 11.5 18 12C17.5 12.5 17.2 13.1 17.2 13.8V17.3C17.2 17.8 16.8 18.2 16.3 18.2C15.8 18.2 15.4 18.6 15.4 19.1C15.4 19.6 15.8 20 16.3 20C17.8 20 19 18.8 19 17.3V13.8C19 13.4 19.3 13.1 19.7 13L20.1 12.9C20.5 12.8 20.8 12.4 20.8 12C20.8 11.6 20.5 11.2 20.1 11.1L19.7 11C19.3 10.9 19 10.6 19 10.2V6.7Z';

export function resolveFileIconKey(filePath: string): FileIconKey {
  const name = formatFilePathParts(filePath).baseName.toLowerCase();
  if (name === 'package.json' || name === 'package-lock.json' || name === '.nvmrc' || name === '.node-version') return 'node';
  if (name === 'pnpm-lock.yaml' || name === 'pnpm-workspace.yaml') return 'pnpm';
  if (/^(?:vite|vitest)\.config\.[cm]?[jt]s$/.test(name)) return 'vite';
  if (/^tsconfig(?:\.[^.]+)?\.json$/.test(name)) return 'ts';
  if (name === '.gitignore' || name === '.gitattributes' || name === '.gitmodules') return 'git';
  if (name === 'license' || name.startsWith('license.')) return 'license';
  if (name === 'makefile' || name.startsWith('.env')) return 'gear';
  if (/\.(?:test|spec)\.[cm]?tsx?$/.test(name)) return 'ts-test';
  if (/\.(?:test|spec)\.[cm]?jsx?$/.test(name)) return 'js-test';

  const dot = name.lastIndexOf('.');
  const ext = dot >= 0 ? name.slice(dot + 1) : '';
  switch (ext) {
    case 'ts':
    case 'mts':
    case 'cts':
      return 'ts';
    case 'tsx':
      return 'react-ts';
    case 'jsx':
      return 'react';
    case 'js':
    case 'mjs':
    case 'cjs':
      return 'js';
    case 'json':
    case 'jsonc':
      return 'brackets-yellow';
    case 'css':
    case 'scss':
    case 'less':
    case 'go':
      return 'brackets-sky';
    case 'html':
    case 'htm':
    case 'xml':
    case 'rs':
      return 'code-orange';
    case 'md':
    case 'mdx':
      return 'markdown';
    case 'py':
      return 'python';
    case 'yml':
    case 'yaml':
    case 'toml':
      return 'yaml';
    case 'sh':
    case 'bash':
    case 'zsh':
    case 'ps1':
    case 'bat':
    case 'cmd':
      return 'shell';
    case 'svg':
      return 'svg';
    case 'proto':
    case 'pbtxt':
      return 'proto';
    case 'lock':
      return 'lock';
    case 'ini':
    case 'cfg':
    case 'conf':
      return 'gear';
    default:
      return 'document';
  }
}

function renderInnerSvg(key: FileIconKey, size: number): React.ReactElement {
  const vb = key === 'shell' || key === 'vite' ? '0 0 25 24' : '0 0 24 24';
  switch (key) {
    case 'ts':
      return <svg width={size} height={size} viewBox={vb} fill="none"><path d={TS_D} fill="#2563EB" /></svg>;
    case 'ts-test':
      return <svg width={size} height={size} viewBox={vb} fill="none"><path d={TS_D} fill="#EA580C" /></svg>;
    case 'js':
      return <svg width={size} height={size} viewBox={vb} fill="none"><path d={JS_D} fill="#F59E0B" /></svg>;
    case 'js-test':
      return <svg width={size} height={size} viewBox={vb} fill="none"><path d={JS_D} fill="#EA580C" /></svg>;
    case 'react-ts':
    case 'react': {
      const c = key === 'react-ts' ? '#2563EB' : '#38BDF8';
      return (
        <svg width={size} height={size} viewBox={vb} fill="none">
          <path d="M12 13.7C12.9 13.7 13.7 12.9 13.7 12C13.7 11.1 12.9 10.3 12 10.3C11.1 10.3 10.3 11.1 10.3 12C10.3 12.9 11.1 13.7 12 13.7Z" fill={c} />
          <path d="M12 15.4C17 15.4 21 13.9 21 12C21 10.1 17 8.6 12 8.6C7 8.6 3 10.1 3 12C3 13.9 7 15.4 12 15.4Z" stroke={c} />
          <path d="M9 13.7C11.5 18 14.9 20.7 16.5 19.8C18.1 18.8 17.5 14.6 15 10.3C12.5 6 9.1 3.3 7.5 4.2C5.9 5.2 6.5 9.4 9 13.7Z" stroke={c} />
          <path d="M9 10.3C6.5 14.6 5.9 18.8 7.5 19.8C9.1 20.7 12.5 18 15 13.7C17.5 9.4 18.1 5.2 16.5 4.2C14.9 3.3 11.5 6 9 10.3Z" stroke={c} />
        </svg>
      );
    }
    case 'brackets-yellow':
      return <svg width={size} height={size} viewBox={vb} fill="none"><path d={BRACKETS_D} fill="#F59E0B" /></svg>;
    case 'brackets-sky':
      return <svg width={size} height={size} viewBox={vb} fill="none"><path d={BRACKETS_D} fill="#0EA5E9" /></svg>;
    case 'code-orange':
      return (
        <svg width={size} height={size} viewBox={vb} fill="none">
          <path d="M6.8 8.5L3 12.3L6.8 16.1" stroke="#EA580C" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M17.2 8.5L21 12.3L17.2 16.1" stroke="#EA580C" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M9.3 18.6L14.7 6" stroke="#EA580C" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'markdown':
      return (
        <svg width={size} height={size} viewBox={vb} fill="none">
          <path d="M3 15.7V8H5.3L7.6 10.8L10 8H12.3V15.7H10V11.3L7.6 14.1L5.3 11.3V15.7H3ZM17.5 15.7L14 12H16.4V8H18.7V12H21L17.5 15.7Z" fill="#60A5FA" />
        </svg>
      );
    case 'node':
      return (
        <svg width={size} height={size} viewBox={vb} fill="none">
          <path fillRule="evenodd" clipRule="evenodd" d="M11.2 21.8C11.5 21.9 11.7 22 12 22C12.3 22 12.5 21.9 12.8 21.8L20.1 17.6C20.6 17.3 20.9 16.8 20.9 16.2V7.8C20.9 7.5 20.8 7.2 20.7 7C20.5 6.8 20.3 6.6 20.1 6.4L12.8 2.2C12.3 1.9 11.7 1.9 11.2 2.2L3.9 6.4C3.4 6.7 3.1 7.2 3.1 7.8V16.2C3.1 16.5 3.2 16.8 3.3 17C3.5 17.2 3.7 17.4 3.9 17.6L5.8 18.7C6.8 19.1 7.1 19.1 7.5 19.1C8.9 19.1 9.7 18.3 9.7 16.8V8.5C9.7 8.4 9.6 8.3 9.5 8.3H8.5C8.4 8.3 8.3 8.4 8.3 8.5V16.8C8.3 17.5 7.7 18.1 6.6 17.6L4.6 16.4C4.5 16.4 4.5 16.3 4.5 16.2V7.8C4.5 7.7 4.5 7.6 4.6 7.6L11.9 3.3C12 3.3 12.1 3.3 12.1 3.3L19.4 7.6C19.5 7.6 19.6 7.7 19.6 7.8V16.2C19.6 16.3 19.5 16.4 19.4 16.4L12.1 20.7C12.1 20.7 12 20.7 11.9 20.7L10 19.5C10 19.5 9.9 19.5 9.8 19.5C9.3 19.8 9.2 19.9 8.7 20C8.6 20.1 8.4 20.1 8.8 20.3L11.2 21.8ZM10.4 13.5C10.4 14.7 11.1 16.2 14.3 16.2C16.6 16.2 17.9 15.3 17.9 13.7C17.9 12.1 16.8 11.7 14.6 11.4C12.3 11.1 12.1 10.9 12.1 10.4C12.1 9.9 12.3 9.3 14 9.3C15.5 9.3 16 9.7 16.3 10.7C16.3 10.8 16.4 10.9 16.5 10.9H17.4C17.5 10.9 17.6 10.8 17.6 10.6C17.5 8.9 16.3 8.1 14 8.1C11.9 8.1 10.6 8.9 10.6 10.4C10.6 12 11.9 12.5 13.9 12.7C16.3 12.9 16.5 13.2 16.5 13.7C16.5 14.5 15.8 14.9 14.3 14.9C12.3 14.9 11.9 14.4 11.8 13.4C11.7 13.3 11.7 13.3 11.5 13.3H10.6C10.5 13.3 10.4 13.3 10.4 13.5Z" fill="#2DD4BF" />
        </svg>
      );
    case 'python':
      return (
        <svg width={size} height={size} viewBox={vb} fill="none">
          <path fillRule="evenodd" clipRule="evenodd" d="M14.6 21.3C14 21.4 13.3 21.5 12.6 21.5C11.9 21.5 11.2 21.4 10.4 21.3C9.3 21.1 8.4 20.2 8.4 19.1V14.9C8.4 13.7 9.3 12.7 10.4 12.7H14.6C16 12.7 17.2 11.4 17.2 10V8H18.7C19.9 8 20.6 8.9 20.9 10.2C21.3 11.9 21.3 13 20.9 14.6C20.6 16.1 19.5 16.8 18.3 16.8H12.5V17.4H16.7V19.1C16.7 20.3 16.4 21 14.6 21.3ZM14.4 18.5C13.9 18.5 13.5 18.9 13.5 19.5C13.5 20 13.9 20.5 14.4 20.5C15 20.5 15.4 20 15.4 19.5C15.4 18.9 15 18.5 14.4 18.5Z" fill="#14B8A6" />
          <path fillRule="evenodd" clipRule="evenodd" d="M9.4 2.7C10 2.6 10.7 2.5 11.4 2.5C12.1 2.5 12.8 2.6 13.6 2.7C14.7 2.9 15.6 3.8 15.6 4.9V9.1C15.6 10.3 14.7 11.3 13.6 11.3H9.4C8 11.3 6.8 12.6 6.8 14V16H5.3C4.1 16 3.4 15.1 3.1 13.8C2.7 12.1 2.7 11 3.1 9.4C3.4 7.9 4.5 7.2 5.7 7.2H11.5V6.6H7.3V4.9C7.3 3.7 7.6 3 9.4 2.7ZM9.6 5.5C10.1 5.5 10.5 5.1 10.5 4.5C10.5 4 10.1 3.5 9.6 3.5C9 3.5 8.6 4 8.6 4.5C8.6 5.1 9 5.5 9.6 5.5Z" fill="#14B8A6" />
        </svg>
      );
    case 'yaml':
      return <svg width={size} height={size} viewBox={vb} fill="none"><path d="M6.5 5.9H9.3L11.9 10.9H12.1L14.7 5.9H17.5L13.2 13.4V17.5H10.8V13.4L6.5 5.9Z" fill="#A78BFA" /></svg>;
    case 'shell':
      return (
        <svg width={size} height={size} viewBox={vb} fill="none">
          <path d="M4.3 17L10.3 11L4.3 5" stroke="#14B8A6" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M12.3 19H20.3" stroke="#14B8A6" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'git':
      return <svg width={size} height={size} viewBox={vb} fill="none"><path d="M20.7 11.2L12.8 3.3C12.3 2.9 11.6 2.9 11.2 3.3L9.5 5L11.6 7C12.1 6.9 12.6 7 13 7.4C13.4 7.8 13.5 8.3 13.3 8.8L15.3 10.8C15.8 10.6 16.4 10.7 16.8 11.1C17.3 11.7 17.3 12.5 16.8 13.1C16.2 13.6 15.4 13.6 14.8 13.1C14.4 12.7 14.3 12.1 14.5 11.6L12.7 9.7V14.6C12.8 14.7 12.9 14.8 13 14.9C13.6 15.4 13.6 16.3 13 16.8C12.5 17.4 11.6 17.4 11.1 16.8C10.5 16.3 10.5 15.4 11.1 14.9C11.2 14.7 11.4 14.6 11.5 14.6V9.6C11.4 9.6 11.2 9.5 11.1 9.3C10.7 8.9 10.6 8.3 10.8 7.8L8.7 5.8L3.3 11.2C2.9 11.6 2.9 12.3 3.3 12.8L11.2 20.7C11.7 21.1 12.4 21.1 12.8 20.7L20.7 12.8C21.1 12.4 21.1 11.7 20.7 11.2" fill="#F87171" /></svg>;
    case 'svg':
      return (
        <svg width={size} height={size} viewBox={vb} fill="none">
          <rect x="5" y="5" width="14" height="14" stroke="#52525B" strokeWidth="1.5" />
          <rect x="3" y="3" width="4" height="4" rx="1" fill="#F472B6" />
          <rect x="17" y="3" width="4" height="4" rx="1" fill="#F472B6" />
          <rect x="17" y="17" width="4" height="4" rx="1" fill="#F472B6" />
          <rect x="3" y="17" width="4" height="4" rx="1" fill="#F472B6" />
        </svg>
      );
    case 'lock':
      return (
        <svg width={size} height={size} viewBox={vb} fill="none">
          <path fillRule="evenodd" clipRule="evenodd" d="M7 10H17C18.7 10 20 11.3 20 13V18C20 19.7 18.7 21 17 21H7C5.3 21 4 19.7 4 18V13C4 11.3 5.3 10 7 10ZM7 12C6.4 12 6 12.4 6 13V18C6 18.6 6.4 19 7 19H17C17.6 19 18 18.6 18 18V13C18 12.4 17.6 12 17 12H7Z" fill="#64748B" />
          <path fillRule="evenodd" clipRule="evenodd" d="M16.3 4.9C15.4 3.6 13.7 3.1 12.4 3C11 2.9 9.2 3.3 8 4.8C7.5 5.5 7.3 6.2 7.2 6.8C7.1 7.5 7 8.1 7 8.8C7 9.5 7 10.3 7.1 11H9.1C8.9 9 8.9 6.9 9.6 6.1C10.8 4.4 13.8 4.9 14.6 6.1C15 6.7 15 8.9 14.9 11H16.9C17 10.2 17 9.4 17 8.6C17 8 17 7.3 16.9 6.8C16.8 6.3 16.7 5.6 16.3 4.9Z" fill="#64748B" />
        </svg>
      );
    case 'gear':
      return <svg width={size} height={size} viewBox={vb} fill="none"><path d="M5.9 5.4C6.5 7.4 5.3 9.6 3.2 10.1L2.1 10.3C2 10.9 2 11.4 2 12C2 12.6 2 13.2 2.1 13.7L3.2 14C5.2 14.5 6.5 16.6 5.9 18.7L5.5 19.9C6.4 20.6 7.3 21.2 8.3 21.6L9.3 20.7C10.7 19.1 13.2 19.1 14.7 20.7L15.6 21.6C16.7 21.2 17.6 20.6 18.4 19.9L18.1 18.6C17.5 16.6 18.7 14.4 20.8 13.9L21.9 13.7C22 13.1 22 12.6 22 12C22 11.4 22 10.8 21.9 10.3L20.8 10C18.8 9.5 17.5 7.4 18.1 5.3L18.5 4.1C17.6 3.4 16.7 2.8 15.7 2.4L14.7 3.3C13.3 4.9 10.8 4.9 9.3 3.3L8.4 2.4C7.3 2.8 6.4 3.4 5.6 4.1L5.9 5.4ZM12 14.8C10.5 14.8 9.3 13.6 9.3 12C9.3 10.4 10.5 9.2 12 9.2C13.5 9.2 14.7 10.4 14.7 12C14.7 13.6 13.5 14.8 12 14.8Z" fill="#64748B" /></svg>;
    case 'vite':
      return (
        <svg width={size} height={size} viewBox={vb} fill="none">
          <path d="M20.9 5.7L12.5 20.8C12.3 21.1 11.9 21.1 11.7 20.8L3.1 5.7C2.9 5.3 3.2 4.9 3.5 5L12 6.5L20.5 5C20.8 4.9 21.1 5.3 20.9 5.7Z" fill="#A855F7" />
          <path d="M16 3L9.8 4.2C9.7 4.3 9.6 4.3 9.6 4.4L9.2 10.9C9.2 11.1 9.3 11.2 9.5 11.2L11.2 10.8C11.4 10.7 11.5 10.9 11.5 11L11 13.6C11 13.8 11.1 13.9 11.3 13.8L12.4 13.5C12.5 13.5 12.7 13.6 12.7 13.8L11.8 17.8C11.8 18 12.1 18.2 12.2 17.9L17.4 7.6C17.5 7.5 17.4 7.3 17.2 7.3L15.4 7.6C15.2 7.7 15.1 7.5 15.1 7.4L16.3 3.3C16.4 3.1 16.2 3 16 3Z" fill="#FBBF24" />
        </svg>
      );
    case 'pnpm':
      return (
        <svg width={size} height={size} viewBox={vb} fill="none">
          <path d="M20 7.8C20 8.3 19.6 8.8 19 8.8H16.2C15.7 8.8 15.2 8.3 15.2 7.8V5C15.2 4.4 15.7 4 16.2 4H19C19.6 4 20 4.4 20 5V7.8ZM14.4 7.8C14.4 8.3 13.9 8.8 13.4 8.8H10.6C10.1 8.8 9.6 8.3 9.6 7.8V5C9.6 4.4 10.1 4 10.6 4H13.4C13.9 4 14.4 4.4 14.4 5V7.8ZM8.8 7.8C8.8 8.3 8.3 8.8 7.8 8.8H5C4.4 8.8 4 8.3 4 7.8V5C4 4.4 4.4 4 5 4H7.8C8.3 4 8.8 4.4 8.8 5V7.8ZM20 13.4C20 13.9 19.6 14.4 19 14.4H16.2C15.7 14.4 15.2 13.9 15.2 13.4V10.6C15.2 10.1 15.7 9.6 16.2 9.6H19C19.6 9.6 20 10.1 20 10.6V13.4Z" fill="#F59E0B" />
          <path d="M14.4 13.4C14.4 13.9 13.9 14.4 13.4 14.4H10.6C10.1 14.4 9.6 13.9 9.6 13.4V10.6C9.6 10.1 10.1 9.6 10.6 9.6H13.4C13.9 9.6 14.4 10.1 14.4 10.6V13.4ZM14.4 19C14.4 19.6 13.9 20 13.4 20H10.6C10.1 20 9.6 19.6 9.6 19V16.2C9.6 15.7 10.1 15.2 10.6 15.2H13.4C13.9 15.2 14.4 15.7 14.4 16.2V19ZM20 19C20 19.6 19.6 20 19 20H16.2C15.7 20 15.2 19.6 15.2 19V16.2C15.2 15.7 15.7 15.2 16.2 15.2H19C19.6 15.2 20 15.7 20 16.2V19ZM8.8 19C8.8 19.6 8.3 20 7.8 20H5C4.4 20 4 19.6 4 19V16.2C4 15.7 4.4 15.2 5 15.2H7.8C8.3 15.2 8.8 15.7 8.8 16.2V19Z" fill="#71717A" />
        </svg>
      );
    case 'proto':
      return (
        <svg width={size} height={size} viewBox={vb} fill="none">
          <path fillRule="evenodd" clipRule="evenodd" d="M10.4 7.7C10.8 8.5 10.6 9.4 9.9 9.8L3.8 13.3C3.1 13.7 2.2 13.5 1.7 12.7C1.3 12 1.6 11.1 2.3 10.7L8.4 7.2C9.1 6.8 10 7 10.4 7.7Z" fill="#F87171" />
          <path fillRule="evenodd" clipRule="evenodd" d="M1.7 11.3C2.2 10.5 3.1 10.3 3.8 10.7L9.9 14.2C10.6 14.6 10.8 15.5 10.4 16.3C10 17 9.1 17.2 8.4 16.8L2.3 13.3C1.6 12.9 1.3 12 1.7 11.3Z" fill="#2563EB" />
          <path fillRule="evenodd" clipRule="evenodd" d="M22.3 11.3C21.8 10.5 20.9 10.3 20.2 10.7L14.1 14.2C13.4 14.6 13.2 15.5 13.6 16.3C14 17 14.9 17.2 15.6 16.8L21.7 13.3C22.4 12.9 22.7 12 22.3 11.3Z" fill="#F59E0B" />
          <path fillRule="evenodd" clipRule="evenodd" d="M13.6 7.7C13.2 8.5 13.4 9.4 14.1 9.8L20.2 13.3C20.9 13.7 21.8 13.5 22.3 12.7C22.7 12 22.4 11.1 21.7 10.7L15.6 7.2C14.9 6.8 14 7 13.6 7.7Z" fill="#2DD4BF" />
        </svg>
      );
    case 'license':
      return (
        <svg width={size} height={size} viewBox={vb} fill="none">
          <path d="M13.8 10.2L15.5 8.5C13.6 6.5 10.4 6.5 8.5 8.5C6.5 10.4 6.5 13.6 8.5 15.5C10.4 17.5 13.6 17.5 15.5 15.5L13.8 13.8C12.8 14.7 11.2 14.7 10.2 13.8C9.3 12.8 9.3 11.2 10.2 10.2C11.2 9.3 12.8 9.3 13.8 10.2Z" fill="#64748B" />
          <path d="M12 2C6.5 2 2 6.5 2 12C2 17.5 6.5 22 12 22C17.5 22 22 17.5 22 12C22 6.5 17.5 2 12 2ZM12 19.5C7.9 19.5 4.5 16.1 4.5 12C4.5 7.9 7.9 4.5 12 4.5C16.1 4.5 19.5 7.9 19.5 12C19.5 16.1 16.1 19.5 12 19.5Z" fill="#64748B" />
        </svg>
      );
    default:
      return (
        <svg width={size} height={size} viewBox={vb} fill="none">
          <path d="M6 3C5.4 3 5 3.4 5 4V20C5 20.6 5.4 21 6 21H18C18.6 21 19 20.6 19 20V8C19 7.7 18.9 7.4 18.6 7.2L13.6 3.2C13.4 3.1 13.2 3 13 3H6Z" stroke="#64748B" strokeWidth="2" strokeLinejoin="round" />
          <path d="M12 4V9H18" stroke="#64748B" strokeWidth="2" strokeLinejoin="round" />
        </svg>
      );
  }
}

export function FileTypeIcon({ filePath, size = 15 }: { filePath: string; size?: number }) {
  const key = resolveFileIconKey(filePath);
  return (
    <span className="agcb-file-icon" aria-hidden="true">
      {renderInnerSvg(key, size)}
    </span>
  );
}
