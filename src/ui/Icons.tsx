import type { JSX } from 'react';

const P = (d: string | JSX.Element) => (props: { size?: number }) => (
  <svg width={props.size ?? 18} height={props.size ?? 18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {typeof d === 'string' ? <path d={d} /> : d}
  </svg>
);

export const IconOpen = P('M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v1H3zM3 10h19l-2 8a2 2 0 0 1-2 1.5H5A2 2 0 0 1 3 18z');
export const IconFit = P('M4 9V5a1 1 0 0 1 1-1h4M15 4h4a1 1 0 0 1 1 1v4M20 15v4a1 1 0 0 1-1 1h-4M9 20H5a1 1 0 0 1-1-1v-4');
export const IconCube = P(
  <>
    <path d="M12 3 4 7.5v9L12 21l8-4.5v-9z" />
    <path d="M4 7.5 12 12l8-4.5M12 12v9" />
  </>,
);
export const IconShaded = P(
  <>
    <path d="M12 3 4 7.5v9L12 21l8-4.5v-9z" fill="currentColor" fillOpacity={0.35} />
  </>,
);
export const IconEdges = P(
  <>
    <path d="M12 3 4 7.5v9L12 21l8-4.5v-9z" fill="currentColor" fillOpacity={0.25} />
    <path d="M4 7.5 12 12l8-4.5M12 12v9" />
  </>,
);
export const IconWire = P(
  <>
    <path d="M12 3 4 7.5v9L12 21l8-4.5v-9z" />
    <path d="M4 7.5 12 12l8-4.5M12 12v9M12 3v9M4 16.5 12 12l8 4.5" strokeDasharray="2 2" />
  </>,
);
export const IconXray = P(
  <>
    <path d="M12 3 4 7.5v9L12 21l8-4.5v-9z" strokeDasharray="3 2" />
    <circle cx="12" cy="12" r="3" fill="currentColor" fillOpacity={0.4} />
  </>,
);
export const IconGrid = P('M3 9h18M3 15h18M9 3v18M15 3v18M3 3h18v18H3z');
export const IconSection = P(
  <>
    <path d="M12 3 4 7.5v9L12 21l8-4.5v-9z" />
    <path d="M2 13 22 9" stroke="#f5a524" strokeWidth={2} />
  </>,
);
export const IconExplode = P('M12 12m-2 0a2 2 0 1 0 4 0a2 2 0 1 0-4 0M12 3v4M12 17v4M3 12h4M17 12h4M5.6 5.6l2.8 2.8M15.6 15.6l2.8 2.8M18.4 5.6l-2.8 2.8M8.4 15.6l-2.8 2.8');
export const IconRuler = P('M3 17 17 3l4 4L7 21zM7 13l2 2M10 10l2 2M13 7l2 2');
export const IconCamera = P(
  <>
    <path d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z" />
    <circle cx="12" cy="13.5" r="3.5" />
  </>,
);
export const IconGear = P(
  <>
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
  </>,
);
export const IconEye = P(
  <>
    <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" />
    <circle cx="12" cy="12" r="3" />
  </>,
);
export const IconEyeOff = P('M3 3l18 18M10.6 5.1A10.8 10.8 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3.2 4.1M6.6 6.6A17.4 17.4 0 0 0 2 12s3.6 7 10 7a9.7 9.7 0 0 0 5.4-1.6M9.9 9.9a3 3 0 0 0 4.2 4.2');
export const IconChevron = P('M9 6l6 6-6 6');
export const IconClose = P('M6 6l12 12M18 6 6 18');
export const IconAssembly = P(
  <>
    <rect x="3" y="3" width="8" height="8" rx="1" />
    <rect x="13" y="13" width="8" height="8" rx="1" />
    <path d="M7 11v6h6" />
  </>,
);
export const IconPart = P(
  <>
    <path d="M12 3 4 7.5v9L12 21l8-4.5v-9z" fill="currentColor" fillOpacity={0.2} />
  </>,
);
export const IconBody = P(<circle cx="12" cy="12" r="6" fill="currentColor" fillOpacity={0.25} />);
export const IconMissing = P('M12 8v5M12 16.5v.5M10.3 3.9 2.4 18a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z');
export const IconTarget = P('M12 12m-7 0a7 7 0 1 0 14 0a7 7 0 1 0-14 0M12 2v3M12 19v3M2 12h3M19 12h3');
export const IconFocus = P('M12 12m-3 0a3 3 0 1 0 6 0a3 3 0 1 0-6 0M3 12h3M18 12h3M12 3v3M12 18v3');
export const IconInfo = P('M12 8h.01M11 12h1v5h1M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z');
export const IconLink = P('M10 14a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1M14 10a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1');
export const IconPerspective = P('M3 6l6 2v8l-6 2zM9 8l12-3v14L9 16');
export const IconHome = P('M3 11 12 4l9 7M5 10v10h5v-6h4v6h5V10');
export const IconFolder = P('M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z');
export const IconMove = P('M12 3v18M3 12h18M12 3l-3 3M12 3l3 3M12 21l-3-3M12 21l3-3M3 12l3-3M3 12l3 3M21 12l-3-3M21 12l-3 3');
/** a face brought down onto a plane */
export const IconOrient = P('M12 3v9M8.5 8.5 12 12l3.5-3.5M3 20l4-5h10l4 5z');
export const IconAxis = P(
  <>
    <circle cx="12" cy="12" r="6" />
    <path d="M12 2v4M12 9v6M12 18v4M2 12h4M9 12h6M18 12h4" />
  </>,
);
export const IconUndo = P('M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11');
export const IconRedo = P('M15 14l5-5-5-5M20 9H9.5a5.5 5.5 0 0 0 0 11H13');
export const IconExport = P('M12 3v12M7 10l5 5 5-5M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2');
/** send a picture to another program */
export const IconSendImage = P(
  <>
    <rect x="2.5" y="5" width="13" height="12" rx="1.5" />
    <path d="M5 14.5l3-3.5 2.5 2.5L12 12l2 2.5" />
    <path d="M14 9h7M18 6l3 3-3 3" />
  </>,
);
/** bill of materials: a sheet with a table on it */
export const IconBom = P(
  <>
    <rect x="4" y="3" width="16" height="18" rx="2" />
    <path d="M4 9h16M4 14h16M10 9v12" />
  </>,
);
/** export: a box with an arrow leaving it */
export const IconExportOut = P('M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5');
/** hide the other parts: a solid cube with crossed-out ghosts around it */
export const IconHideOthers = P(
  <>
    <path d="M12 7 8 9v5l4 2 4-2V9z" fill="currentColor" fillOpacity={0.35} />
    <path d="M3 3l3 3M21 3l-3 3M3 21l3-3M21 21l-3-3" />
  </>,
);
/** the other parts see-through */
export const IconGhostOthers = P(
  <>
    <path d="M12 7 8 9v5l4 2 4-2V9z" fill="currentColor" fillOpacity={0.45} />
    <path d="M5 4 2 5.5v4L5 11l3-1.5v-4zM19 13l-3 1.5v4L19 20l3-1.5v-4z" strokeDasharray="1.6 1.6" />
  </>,
);
/** show every part */
export const IconShowAll = P(
  <>
    <path d="M7 4 4 5.5v4L7 11l3-1.5v-4zM17 4l-3 1.5v4L17 11l3-1.5v-4zM12 13l-3 1.5v4L12 20l3-1.5v-4z" fill="currentColor" fillOpacity={0.3} />
  </>,
);
export const IconRuler2 =P('M4 20V4h4v12h12v4zM4 8h2M4 12h2M8 18v2M12 18v2M16 18v2');
export const IconPrint = P('M7 9V3h10v6M7 17H5a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-2M7 14h10v7H7z');
export const IconDrawing = P('M3 3h18v18H3zM3 15h18M14 15v6M6 6h5v5H6zM14 6h4M14 9h4');
export const IconShotBg = P(
  <>
    <rect x="2.5" y="4" width="19" height="16" rx="2" fill="currentColor" fillOpacity={0.55} />
    <path d="M8 10.5h1.6l1-1.5h2.8l1 1.5H16a.8.8 0 0 1 .8.8v4.4a.8.8 0 0 1-.8.8H8a.8.8 0 0 1-.8-.8v-4.4a.8.8 0 0 1 .8-.8z" fill="#fff" stroke="none" />
    <circle cx="12" cy="13.4" r="1.5" fill="currentColor" stroke="none" />
  </>,
);
export const IconShotWhite = P(
  <>
    <path d="M2.5 6a2 2 0 0 1 2-2h11.5l5.5 5.5V18a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2z" />
    <path d="M16 4v5.5h5.5" />
    <path d="M7 11.5h1.6l1-1.5h2.8l1 1.5H15a.8.8 0 0 1 .8.8v3.9a.8.8 0 0 1-.8.8H7a.8.8 0 0 1-.8-.8v-3.9a.8.8 0 0 1 .8-.8z" />
    <circle cx="11" cy="14.2" r="1.4" />
  </>,
);
