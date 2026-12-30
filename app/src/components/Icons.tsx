import type { ReactNode } from 'react';

function Icon({ children, size = 18 }: { children: ReactNode; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  );
}

export const PlusIcon = () => <Icon><path d="M12 5v14M5 12h14" /></Icon>;
export const SendIcon = () => <Icon><path d="M12 19V5M5.5 11.5 12 5l6.5 6.5" /></Icon>;
export const StopIcon = () => <Icon><rect x="7" y="7" width="10" height="10" rx="1.5" fill="currentColor" stroke="none" /></Icon>;
export const SidebarIcon = () => <Icon><rect x="3.5" y="4.5" width="17" height="15" rx="3" /><path d="M9.5 4.5v15" /></Icon>;
export const MoreIcon = () => <Icon><circle cx="6" cy="12" r="1.2" fill="currentColor" /><circle cx="12" cy="12" r="1.2" fill="currentColor" /><circle cx="18" cy="12" r="1.2" fill="currentColor" /></Icon>;
export const CopyIcon = () => <Icon size={16}><rect x="9" y="9" width="11" height="11" rx="2.5" /><path d="M5.5 15H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v.5" /></Icon>;
export const CheckIcon = () => <Icon size={16}><path d="m5 12.5 4.5 4.5L19 7.5" /></Icon>;
export const EditIcon = () => <Icon size={16}><path d="M4 20h4L19 9a2.1 2.1 0 0 0-3-3L5 17z" /><path d="m14.5 7.5 3 3" /></Icon>;
export const RetryIcon = () => <Icon size={16}><path d="M20 11a8 8 0 1 0-2.3 5.7" /><path d="M20 5v6h-6" /></Icon>;
export const ImageIcon = () => <Icon><rect x="3.5" y="4.5" width="17" height="15" rx="3" /><circle cx="9" cy="10" r="1.6" /><path d="m4 17 5-4.5 4 3.5 3-2.5 4.5 4" /></Icon>;
export const DownIcon = () => <Icon><path d="M12 5v14M5.5 12.5 12 19l6.5-6.5" /></Icon>;
export const SearchIcon = () => <Icon size={16}><circle cx="11" cy="11" r="6.5" /><path d="m16 16 4.5 4.5" /></Icon>;
export const SignOutIcon = () => <Icon><path d="M14 4h3a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3h-3" /><path d="M10 16l-4-4 4-4M6 12h9" /></Icon>;
export const CloseIcon = () => <Icon size={14}><path d="M6 6l12 12M18 6 6 18" /></Icon>;
export const AttachIcon = () => <Icon><path d="M20 11.5 12.2 19.3a4.6 4.6 0 0 1-6.5-6.5l8-8a3.1 3.1 0 0 1 4.4 4.4l-8 8a1.6 1.6 0 0 1-2.2-2.2l7.3-7.3" /></Icon>;
export const FileIcon = () => <Icon><path d="M14 3.5H7.5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2V8z" /><path d="M14 3.5V8h4.5M9 13h6M9 16.5h4" /></Icon>;
export const GearIcon = () => <Icon><circle cx="12" cy="12" r="3" /><path d="M19 12a7 7 0 0 0-.1-1.3l2-1.5-2-3.4-2.3.9a7 7 0 0 0-2.2-1.3L14 3h-4l-.4 2.4a7 7 0 0 0-2.2 1.3l-2.3-.9-2 3.4 2 1.5a7 7 0 0 0 0 2.6l-2 1.5 2 3.4 2.3-.9a7 7 0 0 0 2.2 1.3L10 21h4l.4-2.4a7 7 0 0 0 2.2-1.3l2.3.9 2-3.4-2-1.5c.1-.4.1-.9.1-1.3z" /></Icon>;
export const BackIcon = () => <Icon><path d="M19 12H5M11.5 5.5 5 12l6.5 6.5" /></Icon>;
export const ChevronIcon = () => <Icon size={14}><path d="m6 9 6 6 6-6" /></Icon>;
export const IdeaIcon = () => <Icon size={16}><path d="M9 18h6M10 21h4" /><path d="M12 3a6 6 0 0 0-3.6 10.8c.6.5 1 1.3 1 2.2h5.2c0-.9.4-1.700 1-2.200A6 6 0 0 0 12 3z" /></Icon>;
export const MailIcon = () => <Icon size={16}><rect x="3" y="5.500" width="18" height="13" rx="2.500" /><path d="m4 7.500 8 6 8-6" /></Icon>;
export const CodeIcon = () => <Icon size={16}><path d="m8.500 8-4.500 4 4.500 4M15.500 8l4.500 4-4.500 4M13.500 5.500l-3 13" /></Icon>;
export const PlanIcon = () => <Icon size={16}><rect x="3.500" y="5" width="17" height="15" rx="2.500" /><path d="M3.500 10h17M8 3v4M16 3v4" /></Icon>;
export const DownloadIcon = () => <Icon size={16}><path d="M12 4v11M7 10.500l5 5 5-5M5 19.500h14" /></Icon>;
export const GlobeIcon = () => <Icon><circle cx="12" cy="12" r="8.5" /><path d="M3.500 12h17M12 3.500c2.500 2.700 2.500 14.300 0 17M12 3.500c-2.500 2.700-2.500 14.300 0 17" /></Icon>;
