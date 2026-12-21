import { antigravityFolderSvg, renderAntigravityFileIconHtml } from './file-icons';

export function pixelWhaleSvg(size = 18, className = ''): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 20 20" shape-rendering="crispEdges"${className ? ` class="${className}"` : ''} aria-hidden="true">
    <rect x="8" y="2" width="1" height="1" fill="#FEF08A"/>
    <rect x="7" y="3" width="1" height="1" fill="#FEF08A"/>
    <rect x="8" y="3" width="1" height="1" fill="#FACC15"/>
    <rect x="9" y="3" width="1" height="1" fill="#FEF08A"/>
    <rect x="8" y="4" width="1" height="1" fill="#FACC15"/>
    <rect x="11" y="3" width="1" height="1" fill="#FB7185"/>
    <rect x="5" y="4" width="1" height="1" fill="#34D399"/>
    <rect x="6" y="6" width="6" height="1" fill="#1E294B"/>
    <rect x="5" y="7" width="1" height="1" fill="#1E294B"/>
    <rect x="6" y="7" width="4" height="1" fill="#BAE6FD"/>
    <rect x="10" y="7" width="2" height="1" fill="#60A5FA"/>
    <rect x="12" y="7" width="1" height="1" fill="#1E294B"/>
    <rect x="15" y="7" width="2" height="1" fill="#1E294B"/>
    <rect x="4" y="8" width="1" height="1" fill="#1E294B"/>
    <rect x="5" y="8" width="3" height="1" fill="#BAE6FD"/>
    <rect x="8" y="8" width="3" height="1" fill="#60A5FA"/>
    <rect x="11" y="8" width="1" height="1" fill="#3B82F6"/>
    <rect x="12" y="8" width="1" height="1" fill="#1E294B"/>
    <rect x="14" y="8" width="1" height="1" fill="#1E294B"/>
    <rect x="15" y="8" width="2" height="1" fill="#60A5FA"/>
    <rect x="17" y="8" width="1" height="1" fill="#1E294B"/>
    <rect x="3" y="9" width="1" height="1" fill="#1E294B"/>
    <rect x="4" y="9" width="2" height="1" fill="#BAE6FD"/>
    <rect x="6" y="9" width="3" height="1" fill="#60A5FA"/>
    <rect x="9" y="9" width="4" height="1" fill="#3B82F6"/>
    <rect x="13" y="9" width="1" height="1" fill="#1E294B"/>
    <rect x="14" y="9" width="3" height="1" fill="#3B82F6"/>
    <rect x="17" y="9" width="1" height="1" fill="#1E294B"/>
    <rect x="3" y="10" width="1" height="1" fill="#1E294B"/>
    <rect x="4" y="10" width="2" height="1" fill="#60A5FA"/>
    <rect x="6" y="10" width="1" height="1" fill="#FFFFFF"/>
    <rect x="7" y="10" width="1" height="1" fill="#111827"/>
    <rect x="8" y="10" width="5" height="1" fill="#3B82F6"/>
    <rect x="13" y="10" width="3" height="1" fill="#2563EB"/>
    <rect x="16" y="10" width="2" height="1" fill="#1E294B"/>
    <rect x="3" y="11" width="1" height="1" fill="#1E294B"/>
    <rect x="4" y="11" width="1" height="1" fill="#60A5FA"/>
    <rect x="5" y="11" width="1" height="1" fill="#3B82F6"/>
    <rect x="6" y="11" width="2" height="1" fill="#111827"/>
    <rect x="8" y="11" width="5" height="1" fill="#3B82F6"/>
    <rect x="13" y="11" width="2" height="1" fill="#2563EB"/>
    <rect x="15" y="11" width="1" height="1" fill="#1E294B"/>
    <rect x="3" y="12" width="1" height="1" fill="#1E294B"/>
    <rect x="4" y="12" width="1" height="1" fill="#3B82F6"/>
    <rect x="5" y="12" width="2" height="1" fill="#FDA4AF"/>
    <rect x="7" y="12" width="5" height="1" fill="#3B82F6"/>
    <rect x="12" y="12" width="2" height="1" fill="#2563EB"/>
    <rect x="14" y="12" width="1" height="1" fill="#1E294B"/>
    <rect x="4" y="13" width="1" height="1" fill="#1E294B"/>
    <rect x="5" y="13" width="6" height="1" fill="#F0F9FF"/>
    <rect x="11" y="13" width="2" height="1" fill="#2563EB"/>
    <rect x="13" y="13" width="1" height="1" fill="#1E294B"/>
    <rect x="5" y="14" width="1" height="1" fill="#1E294B"/>
    <rect x="6" y="14" width="5" height="1" fill="#F0F9FF"/>
    <rect x="11" y="14" width="1" height="1" fill="#2563EB"/>
    <rect x="12" y="14" width="1" height="1" fill="#1E294B"/>
    <rect x="6" y="15" width="6" height="1" fill="#1E294B"/>
  </svg>`;
}

const P = 'class="ag-icon" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';

export function iconChevron(open = false, size = 12): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 16 16" class="ag-chevron${open ? ' open' : ''}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 4l4 4-4 4"/></svg>`;
}

export function iconSearch(size = 14): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 16 16" ${P}><circle cx="7" cy="7" r="4.25"/><path d="m10.25 10.25 3.25 3.25"/></svg>`;
}

export function iconFilter(size = 16): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 16 16" ${P}><path d="M2.5 4.5h11M4.5 8h7M6.5 11.5h3"/></svg>`;
}

export function iconRefresh(size = 15): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 16 16" ${P}><path d="M13 8a5 5 0 1 1-1.3-3.4"/><path d="M13 2.8v2.5h-2.5"/></svg>`;
}

export function iconTrash(size = 15): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 16 16" ${P}><path d="M3 4.5h10"/><path d="M6 4.5V3h4v1.5"/><path d="M4.5 4.5l.6 8.5h5.8l.6-8.5"/></svg>`;
}

export function iconBack(size = 15): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 16 16" ${P}><path d="M10.5 3.5 6 8l4.5 4.5"/></svg>`;
}

export function iconExternalFile(size = 13): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 16 16" ${P}><path d="M6.5 3.5H4A1.5 1.5 0 0 0 2.5 5v7A1.5 1.5 0 0 0 4 13.5h7A1.5 1.5 0 0 0 12.5 12V9.5"/><path d="M9.5 2.5h4v4"/><path d="M13.5 2.5 7.5 8.5"/></svg>`;
}

export function iconChatBubble(size = 14): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 16 16" ${P}><path d="M2.5 3.5h11a1 1 0 0 1 1 1v6.2a1 1 0 0 1-1 1H6.5L3.5 14v-2.3h-1a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1Z"/></svg>`;
}

export function iconFolder(size = 15): string {
  return antigravityFolderSvg(size);
}

export function iconBranch(size = 13): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 16 16" ${P}><circle cx="4.5" cy="3.5" r="1.5"/><circle cx="11.5" cy="5.5" r="1.5"/><circle cx="4.5" cy="12.5" r="1.5"/><path d="M4.5 5v6M4.5 8.5c0-1.5 1.5-2 7-1.5v-.5"/></svg>`;
}

export function renderFileBadgeHtml(filePath: string): string {
  return renderAntigravityFileIconHtml(filePath, 15);
}

export function iconEvent(kind: string, size = 14): string {
  switch (kind) {
    case 'thought':
      return `<svg width="${size}" height="${size}" viewBox="0 0 16 16" ${P}><path d="M8 2.5a4.5 4.5 0 0 0-2.8 8c.4.3.6.8.6 1.3V12h4.4v-.2c0-.5.2-1 .6-1.3A4.5 4.5 0 0 0 8 2.5Z"/><path d="M6.4 13.8h3.2"/></svg>`;
    case 'ran':
      return `<svg width="${size}" height="${size}" viewBox="0 0 16 16" ${P}><rect x="2" y="3" width="12" height="10" rx="2"/><path d="M5 6.5l2 1.8-2 1.7"/><path d="M8.5 10H11"/></svg>`;
    case 'edited':
      return `<svg width="${size}" height="${size}" viewBox="0 0 16 16" ${P}><path d="M11.3 2.7a1.4 1.4 0 0 1 2 2L5.6 12.4 3 13l.6-2.6 7.7-7.7Z"/></svg>`;
    case 'team':
      return `<svg width="${size}" height="${size}" viewBox="0 0 16 16" ${P}><circle cx="6" cy="5.5" r="2"/><path d="M2.5 12.5a3.5 3.5 0 0 1 7 0"/><circle cx="11.2" cy="6.2" r="1.5"/><path d="M10.5 9.8a2.8 2.8 0 0 1 3 2.7"/></svg>`;
    case 'approval':
      return `<svg width="${size}" height="${size}" viewBox="0 0 16 16" ${P}><path d="M8 2.2 3.2 4.2v3.6c0 3 2 5 4.8 6 2.8-1 4.8-3 4.8-6V4.2L8 2.2Z"/></svg>`;
    case 'question':
      return `<svg width="${size}" height="${size}" viewBox="0 0 16 16" ${P}><circle cx="8" cy="8" r="5.5"/><path d="M6.4 6.2a1.7 1.7 0 0 1 3.2.8c0 1.2-1.6 1.5-1.6 2.5"/></svg>`;
    case 'error':
      return `<svg width="${size}" height="${size}" viewBox="0 0 16 16" ${P}><path d="M8 2.4 2.2 13h11.6L8 2.4Z"/><path d="M8 6.5v3"/></svg>`;
    case 'status':
      return `<svg width="${size}" height="${size}" viewBox="0 0 16 16" ${P}><circle cx="8" cy="8" r="5.2"/><path d="M8 5.2v3.2"/><circle cx="8" cy="11" r="0.6" fill="currentColor"/></svg>`;
    default:
      return `<svg width="${size}" height="${size}" viewBox="0 0 16 16" ${P}><path d="M9.5 2H4.5A1.5 1.5 0 0 0 3 3.5v9A1.5 1.5 0 0 0 4.5 14h7a1.5 1.5 0 0 0 1.5-1.5V5.5L9.5 2Z"/><path d="M9.5 2v3.5H13"/></svg>`;
  }
}
