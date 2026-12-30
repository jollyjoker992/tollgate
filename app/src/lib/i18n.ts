import { useSyncExternalStore } from 'react';

/**
 * Every piece of text the app shows, in English and Vietnamese. Vietnamese
 * is the default. Text with a variable part is a function, so each language
 * can put the words in its own order.
 */
export type Language = 'vi' | 'en';
export const LANGUAGES: { id: Language; name: string }[] = [
  { id: 'vi', name: 'Tiếng Việt' },
  { id: 'en', name: 'English' },
];

/** Kinds of file that have no text to read. */
export type UnreadableKind = 'archive' | 'audio' | 'video' | 'font' | 'database' | 'design';

const number = (n: number, locale: string): string => n.toLocaleString(locale);

const en = {
  // ---- sign in ----
  signInPrompt: 'Sign in with the key you were given.',
  key: 'Key',
  server: 'Server',
  checking: 'Checking…',
  signIn: 'Sign in',
  keyKept: 'Your key is kept in this browser until you sign out.',
  badServer: 'Enter the server address in full, starting with https://',
  keyRejected: 'That key was not accepted by this server.',
  signInFailed: 'Could not sign in.',
  language: 'Language',

  // ---- sidebar ----
  conversations: 'Conversations',
  hideSidebar: 'Hide sidebar',
  showSidebar: 'Show sidebar',
  newChat: 'New chat',
  searchChats: 'Search chats',
  today: 'Today',
  yesterday: 'Yesterday',
  last7: 'Previous 7 days',
  last30: 'Previous 30 days',
  older: 'Older',
  noMatch: 'No chats match.',
  historyEmpty: 'Your chats will appear here.',
  history: 'Chat history',
  untitled: 'New chat',
  conversationTitle: 'Conversation title',
  optionsFor: (title: string) => `Options for ${title}`,
  rename: 'Rename',
  delete: 'Delete',
  confirmDelete: 'Click again to delete',
  budgetLeft: (amount: string) => `${amount} left`,
  budgetOf: (amount: string) => `of ${amount}`,
  budgetTitle: (spent: string, budget: string, period: string) =>
    `${spent} of ${budget} used in ${new Date(`${period}-01T00:00:00Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })}`,
  budgetUsed: (percent: number) => `${percent}% of this month's budget used`,
  budgetCaption: 'Budget this month',
  signOut: 'Sign out',

  // ---- welcome ----
  greeting: (hour: number, name: string | undefined) => {
    const hello = hour < 5 ? 'Still up' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
    const first = name?.trim().split(/\s+/)[0];
    return `${hello}${first ? `, ${first}` : ''}${hour < 5 ? '?' : '.'}`;
  },
  welcomeAsk: 'What would you like to work on?',
  noModels: 'No models are available for your key yet. Ask whoever gave you the key.',
  starters: [
    'Explain something I should understand better',
    'Help me write a clear, short email',
    'Review this code for bugs',
    'Plan my week from a list of tasks',
  ],

  // ---- chat ----
  loadingConversation: 'Loading conversation…',
  scrollToLatest: 'Scroll to latest',
  dismiss: 'Dismiss',
  close: 'Close',
  fineprint: 'Replies are written by AI and can be wrong. Check anything important.',
  dropHint: 'Drop files to attach',
  fileViewHint: 'The text read from this file, as the model receives it',
  image: 'Image',
  you: 'You',
  assistant: 'Assistant',
  viewImage: 'View image',
  lostImages: (n: number) => (n === 1 ? 'An image from this message is no longer stored.' : `${n} images from this message are no longer stored.`),
  editMessage: 'Edit message',
  editHint: 'Sending replaces everything after this message.',
  cancel: 'Cancel',
  copyMessage: 'Copy message',
  copyReply: 'Copy reply',
  copyCode: 'Copy code',
  copied: 'Copied',
  plainText: 'text',
  writing: 'Writing a reply',
  stopped: 'Stopped.',
  stoppedEmpty: 'Stopped before a reply arrived.',
  tryAgain: 'Try again',
  viewFile: (name: string) => `View what was read from ${name}`,

  // ---- composer ----
  messagePlaceholder: 'Message parley',
  message: 'Message',
  attachFiles: 'Attach files',
  attach: 'Attach',
  model: 'Model',
  noModelsShort: 'No models available',
  stop: 'Stop',
  stopHint: 'Stop (Esc)',
  send: 'Send',
  imageNumber: (n: number) => `Image ${n}`,
  removeImage: (n: number) => `Remove image ${n}`,
  remove: (name: string) => `Remove ${name}`,
  reading: (n: number) => (n === 1 ? 'Reading file…' : `Reading ${n} files…`),
  characters: (n: number) => `${number(n, 'en-US')} characters`,
  tooManyImages: (max: number) => `Only ${max} images fit in one message.`,
  tooManyFiles: (max: number) => `Only ${max} files fit in one message.`,
  wouldBeTooLong: (name: string) => `${name} would make this message too long. Send it in a separate message.`,
  couldNotAttach: (name: string) => `${name} could not be attached.`,

  // ---- problems ----
  somethingWrong: 'Something went wrong.',
  conversationGone: 'That conversation no longer exists.',
  imageTitle: 'Image',
  keyExpired: 'This key is not valid any more. Sign in again.',
  budgetUsedUp: 'Your budget for this month is used up. It resets on the 1st.',
  modelNotAllowed: 'Your key is not allowed to use this model.',
  messageTooLarge: 'That message is too large to send. Try fewer or smaller files.',
  tooFast: 'You are sending messages too quickly. Wait a moment and try again.',
  serviceTrouble: 'The AI service is having trouble. Try again in a few minutes.',
  serverError: (status: number) => `The server answered with an error (${status}).`,
  unreachable: 'Could not reach the server. Check your connection.',
  emptyReply: 'The server sent an empty reply.',
  modelError: 'The model stopped with an error.',

  // ---- files ----
  thatFile: 'That file',
  isProgram: (name: string) => `${name} is a program or system file. Those can't be attached.`,
  over20Mb: (name: string) => `${name} is larger than 20 MB.`,
  isEmpty: (name: string) => `${name} is empty.`,
  pdfLocked: (name: string) => `${name} is password-protected.`,
  cannotOpen: (name: string) => `${name} could not be opened.`,
  pdfNoText: (name: string) => `${name} has no selectable text (it may be a scan). Attach images of its pages instead.`,
  isArchive: (name: string) => `${name} is an archive. Attach the files inside it instead.`,
  hasNoText: (name: string) => `${name} has no text in it.`,
  unreadable: (name: string, kind: UnreadableKind) =>
    `${name} is ${{ archive: 'an archive', audio: 'an audio file', video: 'a video file', font: 'a font', database: 'a database', design: 'a design file' }[kind]}, which can't be read.`,
  oldOffice: (name: string) => `${name} is in an old Office format. Save it as .docx, .xlsx or .pptx and try again.`,
  notText: (name: string) => `${name} isn't a kind of file that can be read: it has no text in it.`,
  tooLong: (name: string, length: number, limit: number) =>
    `${name} is too long to send (${number(length, 'en-US')} characters; the limit is ${number(limit, 'en-US')}).`,
  notAnImage: (name: string) => `${name} is not an image.`,
  imageUnopenable: (name: string) => `${name} could not be opened.`,
  fileUnreadable: 'Could not read that file.',

  // ---- settings ----
  settings: 'Settings',
  backToChat: 'Back to chat',
  general: 'General',
  appearance: 'Appearance',
  themeSystem: 'Match system',
  themeLight: 'Light',
  themeDark: 'Dark',
  textSize: 'Text size',
  textSizeHint: 'Applies to messages and the message box.',
  sizeSmall: 'Small',
  sizeDefault: 'Default',
  sizeLarge: 'Large',
  chatSection: 'Chat',
  defaultModel: 'Model for new chats',
  lastUsedModel: 'The one I used last',
  sendWith: 'Send messages with',
  sendWithEnter: 'Enter (Shift+Enter for a new line)',
  sendWithModEnter: 'Ctrl/⌘+Enter (Enter for a new line)',
  instructions: 'Custom instructions',
  instructionsHint:
    'Tell parley how you would like to be answered: tone, length, language, what you do. This is sent with every new chat; chats already under way keep the instructions they started with.',
  instructionsPlaceholder: 'For example: Keep answers short. I am a backend developer.',
  saved: 'Saved',
  account: 'Account',
  name: 'Name',
  signOutHint: 'Signing out removes your key from this browser. Your chats stay on the server.',
  usage: 'Usage this month',
  budget: 'Budget',
  usedOf: (used: string, total: string) => `${used} of ${total} used`,
  resetsMonthly: 'Resets on the 1st of each month.',
  fileStorage: 'File storage',
  storageHint: 'When storage is full, the oldest files are removed to make room.',
  limits: 'Limits',
  rateLimit: (perMinute: number) => (perMinute ? `Up to ${perMinute} messages a minute` : 'No limit on messages per minute'),
  replyLimit: (tokens: number | null) => (tokens ? `Replies up to ${number(tokens, 'en-US')} tokens long` : 'Reply length is set by each model'),
  modelsAllowed: 'Models you can use',
  yourData: 'Your data',
  exportChats: 'Export all chats',
  exportHint: 'Downloads every chat in one JSON file. Attached images are not included.',
  exportAction: 'Export',
  exporting: (done: number, total: number) => `Exporting ${done} of ${total}…`,
  noChatsYet: 'There are no chats yet.',
  deleteAllChats: 'Delete all chats',
  deleteAllHint: 'Removes every chat and its files from the server. This cannot be undone.',
  deleteAllAction: 'Delete all',
  deleteAllConfirm: (count: number) => (count === 1 ? 'Yes, delete my 1 chat for good' : `Yes, delete all ${count} chats for good`),
  deleting: (done: number, total: number) => `Deleting ${done} of ${total}…`,
  deletedAll: 'All chats have been deleted.',
  appSection: 'App',
  installApp: 'Install parley',
  installHint: 'Put parley on your home screen and open it like any other app.',
  installButton: 'Install',
  installed: 'Installed',
  installManual: 'In Safari, tap the Share button, then "Add to Home Screen".',
  shortcuts: 'Keyboard shortcuts',
  shortcutSend: 'Send a message',
  shortcutNewLine: 'Start a new line',
  shortcutStop: 'Stop a reply',
  shortcutNewChat: 'Start a new chat',

  // ---- working on files with code ----
  workOnFiles: 'Work on files',
  workOnFilesHint: 'The AI opens these files with code and can give you new files back. They are sent to the AI provider as they are, and deleted there when the job ends.',
  workingOnFiles: 'Working on your files…',
  stepsTaken: (n: number) => (n === 1 ? 'What I did: 1 step' : `What I did: ${n} steps`),
  download: (name: string) => `Download ${name}`,
  needsClaude: (name: string) => `${name} can only be worked on as a file, which needs a Claude model. Choose a Claude model, then attach it again.`,
  jobTooBig: 'Together these files are too large to work on (the limit is 12 MB).',
  fileGone: 'That file is no longer stored.',
  attachAgain: 'The files for that message are no longer here. They are sent once and not kept. Attach them again in a new message.',

  // ---- the composer's menu: research and images ----
  addMenu: 'Add files and tools',
  attachHint: 'Documents, spreadsheets, images',
  deepResearch: 'Deep research',
  deepResearchHint: 'Searches the web and answers with sources',
  needsClaudeModel: 'Not available with this model yet',
  createImage: 'Create image',
  createImageHint: 'Describe a picture and get it made',
  imageNoAttachments: 'Remove the attachments first',
  turnOff: (name: string) => `Turn off ${name}`,
  imagePlaceholder: 'Describe the image you want',
  researchPlaceholder: 'What should I research?',
  busyWith: { files: 'Working on your files…', search: 'Searching the web…', image: 'Creating your image…' },
  sources: 'Sources',
  imageFailed: 'The image could not be created.',
};

export type Strings = typeof en;

const vi: Strings = {
  // ---- đăng nhập ----
  signInPrompt: 'Đăng nhập bằng khóa bạn được cấp.',
  key: 'Khóa',
  server: 'Máy chủ',
  checking: 'Đang kiểm tra…',
  signIn: 'Đăng nhập',
  keyKept: 'Khóa được lưu trên trình duyệt này cho đến khi bạn đăng xuất.',
  badServer: 'Hãy nhập đầy đủ địa chỉ máy chủ, bắt đầu bằng https://',
  keyRejected: 'Máy chủ này không chấp nhận khóa đó.',
  signInFailed: 'Không đăng nhập được.',
  language: 'Ngôn ngữ',

  // ---- thanh bên ----
  conversations: 'Các cuộc trò chuyện',
  hideSidebar: 'Ẩn thanh bên',
  showSidebar: 'Hiện thanh bên',
  newChat: 'Trò chuyện mới',
  searchChats: 'Tìm cuộc trò chuyện',
  today: 'Hôm nay',
  yesterday: 'Hôm qua',
  last7: '7 ngày qua',
  last30: '30 ngày qua',
  older: 'Cũ hơn',
  noMatch: 'Không tìm thấy cuộc trò chuyện nào.',
  historyEmpty: 'Các cuộc trò chuyện của bạn sẽ hiện ở đây.',
  history: 'Lịch sử trò chuyện',
  untitled: 'Trò chuyện mới',
  conversationTitle: 'Tên cuộc trò chuyện',
  optionsFor: (title) => `Tùy chọn cho “${title}”`,
  rename: 'Đổi tên',
  delete: 'Xóa',
  confirmDelete: 'Bấm lần nữa để xóa',
  budgetLeft: (amount) => `Còn ${amount}`,
  budgetOf: (amount) => `trên ${amount}`,
  budgetTitle: (spent, budget, period) => {
    const [year, month] = period.split('-');
    return `Đã dùng ${spent} trên ${budget} trong tháng ${Number(month)}/${year}`;
  },
  budgetUsed: (percent) => `Đã dùng ${percent}% ngân sách tháng này`,
  budgetCaption: 'Ngân sách tháng này',
  signOut: 'Đăng xuất',

  // ---- màn hình chào ----
  // Tên người Việt đặt họ trước, tên sau, nên không tách "tên gọi" ở đây: dùng cả tên như đã nhập.
  greeting: (hour, name) => {
    const who = name?.trim();
    if (hour < 5) return `Khuya rồi, ${who || 'bạn'} vẫn chưa ngủ à?`;
    const hello = hour < 11 ? 'Chào buổi sáng' : hour < 13 ? 'Chào buổi trưa' : hour < 18 ? 'Chào buổi chiều' : 'Chào buổi tối';
    return `${hello}${who ? `, ${who}` : ''}.`;
  },
  welcomeAsk: 'Hôm nay bạn muốn làm gì?',
  noModels: 'Khóa của bạn chưa được cấp mô hình nào. Hãy hỏi người đã cấp khóa cho bạn.',
  starters: [
    'Giải thích giúp tôi một điều tôi chưa hiểu rõ',
    'Giúp tôi viết một email ngắn gọn, rõ ý',
    'Xem giúp đoạn mã này có lỗi gì không',
    'Lên kế hoạch tuần từ danh sách việc cần làm',
  ],

  // ---- trò chuyện ----
  loadingConversation: 'Đang tải cuộc trò chuyện…',
  scrollToLatest: 'Xuống tin mới nhất',
  dismiss: 'Bỏ qua',
  close: 'Đóng',
  fineprint: 'Câu trả lời do AI viết và có thể sai. Hãy kiểm tra lại những điều quan trọng.',
  dropHint: 'Thả tệp vào đây để đính kèm',
  fileViewHint: 'Nội dung đọc được từ tệp này, đúng như mô hình nhận được',
  image: 'Hình ảnh',
  you: 'Bạn',
  assistant: 'Trợ lý',
  viewImage: 'Xem ảnh',
  lostImages: (n) => (n === 1 ? 'Một ảnh trong tin nhắn này không còn được lưu.' : `${n} ảnh trong tin nhắn này không còn được lưu.`),
  editMessage: 'Sửa tin nhắn',
  editHint: 'Khi gửi, mọi nội dung phía sau tin nhắn này sẽ được thay mới.',
  cancel: 'Hủy',
  copyMessage: 'Sao chép tin nhắn',
  copyReply: 'Sao chép câu trả lời',
  copyCode: 'Sao chép mã',
  copied: 'Đã sao chép',
  plainText: 'văn bản',
  writing: 'Đang soạn câu trả lời',
  stopped: 'Đã dừng.',
  stoppedEmpty: 'Đã dừng trước khi có câu trả lời.',
  tryAgain: 'Thử lại',
  viewFile: (name) => `Xem nội dung đọc được từ ${name}`,

  // ---- ô soạn tin ----
  messagePlaceholder: 'Nhắn cho parley',
  message: 'Tin nhắn',
  attachFiles: 'Đính kèm tệp',
  attach: 'Đính kèm',
  model: 'Mô hình',
  noModelsShort: 'Chưa có mô hình nào',
  stop: 'Dừng',
  stopHint: 'Dừng (Esc)',
  send: 'Gửi',
  imageNumber: (n) => `Ảnh ${n}`,
  removeImage: (n) => `Bỏ ảnh ${n}`,
  remove: (name) => `Bỏ ${name}`,
  reading: (n) => (n === 1 ? 'Đang đọc tệp…' : `Đang đọc ${n} tệp…`),
  characters: (n) => `${number(n, 'vi-VN')} ký tự`,
  tooManyImages: (max) => `Mỗi tin nhắn chỉ đính kèm được tối đa ${max} ảnh.`,
  tooManyFiles: (max) => `Mỗi tin nhắn chỉ đính kèm được tối đa ${max} tệp.`,
  wouldBeTooLong: (name) => `Thêm ${name} thì tin nhắn sẽ quá dài. Hãy gửi tệp này trong một tin nhắn riêng.`,
  couldNotAttach: (name) => `Không đính kèm được ${name}.`,

  // ---- sự cố ----
  somethingWrong: 'Đã có lỗi xảy ra.',
  conversationGone: 'Cuộc trò chuyện đó không còn nữa.',
  imageTitle: 'Hình ảnh',
  keyExpired: 'Khóa này không còn dùng được. Hãy đăng nhập lại.',
  budgetUsedUp: 'Bạn đã dùng hết ngân sách của tháng này. Ngân sách sẽ được làm mới vào ngày 1.',
  modelNotAllowed: 'Khóa của bạn không được phép dùng mô hình này.',
  messageTooLarge: 'Tin nhắn quá lớn nên không gửi được. Hãy bớt tệp hoặc dùng tệp nhỏ hơn.',
  tooFast: 'Bạn đang gửi tin quá nhanh. Hãy đợi một chút rồi thử lại.',
  serviceTrouble: 'Dịch vụ AI đang gặp trục trặc. Hãy thử lại sau ít phút.',
  serverError: (status) => `Máy chủ báo lỗi (${status}).`,
  unreachable: 'Không kết nối được với máy chủ. Hãy kiểm tra kết nối mạng.',
  emptyReply: 'Máy chủ không trả về nội dung nào.',
  modelError: 'Mô hình gặp lỗi nên đã dừng lại.',

  // ---- tệp ----
  thatFile: 'Tệp đó',
  isProgram: (name) => `${name} là tệp chương trình hoặc tệp hệ thống nên không đính kèm được.`,
  over20Mb: (name) => `${name} lớn hơn 20 MB.`,
  isEmpty: (name) => `${name} không có nội dung.`,
  pdfLocked: (name) => `${name} được bảo vệ bằng mật khẩu.`,
  cannotOpen: (name) => `Không mở được ${name}.`,
  pdfNoText: (name) => `${name} không có chữ để đọc (có thể là bản quét). Hãy đính kèm ảnh chụp các trang thay vào đó.`,
  isArchive: (name) => `${name} là tệp nén. Hãy đính kèm các tệp bên trong thay vào đó.`,
  hasNoText: (name) => `${name} không chứa chữ nào.`,
  unreadable: (name, kind) =>
    `${name} là ${{ archive: 'tệp nén', audio: 'tệp âm thanh', video: 'tệp video', font: 'tệp phông chữ', database: 'tệp cơ sở dữ liệu', design: 'tệp thiết kế' }[kind]} nên không đọc được.`,
  oldOffice: (name) => `${name} dùng định dạng Office cũ. Hãy lưu lại thành .docx, .xlsx hoặc .pptx rồi thử lại.`,
  notText: (name) => `${name} không phải loại tệp đọc được vì bên trong không có chữ.`,
  tooLong: (name, length, limit) => `${name} quá dài nên không gửi được (${number(length, 'vi-VN')} ký tự; giới hạn là ${number(limit, 'vi-VN')}).`,
  notAnImage: (name) => `${name} không phải là ảnh.`,
  imageUnopenable: (name) => `Không mở được ${name}.`,
  fileUnreadable: 'Không đọc được tệp đó.',

  // ---- cài đặt ----
  settings: 'Cài đặt',
  backToChat: 'Quay lại trò chuyện',
  general: 'Chung',
  appearance: 'Giao diện',
  themeSystem: 'Theo hệ thống',
  themeLight: 'Sáng',
  themeDark: 'Tối',
  textSize: 'Cỡ chữ',
  textSizeHint: 'Áp dụng cho tin nhắn và ô soạn tin.',
  sizeSmall: 'Nhỏ',
  sizeDefault: 'Vừa',
  sizeLarge: 'Lớn',
  chatSection: 'Trò chuyện',
  defaultModel: 'Mô hình cho cuộc trò chuyện mới',
  lastUsedModel: 'Mô hình tôi dùng gần nhất',
  sendWith: 'Gửi tin nhắn bằng',
  sendWithEnter: 'Enter (Shift+Enter để xuống dòng)',
  sendWithModEnter: 'Ctrl/⌘+Enter (Enter để xuống dòng)',
  instructions: 'Hướng dẫn riêng',
  instructionsHint:
    'Cho parley biết bạn muốn được trả lời thế nào: giọng văn, độ dài, ngôn ngữ, công việc của bạn. Nội dung này được gửi kèm mỗi cuộc trò chuyện mới; những cuộc đang dở vẫn giữ hướng dẫn lúc bắt đầu.',
  instructionsPlaceholder: 'Ví dụ: Trả lời ngắn gọn. Tôi là lập trình viên backend.',
  saved: 'Đã lưu',
  account: 'Tài khoản',
  name: 'Tên',
  signOutHint: 'Đăng xuất sẽ xóa khóa khỏi trình duyệt này. Các cuộc trò chuyện vẫn được giữ trên máy chủ.',
  usage: 'Mức sử dụng tháng này',
  budget: 'Ngân sách',
  usedOf: (used, total) => `Đã dùng ${used} trên ${total}`,
  resetsMonthly: 'Được làm mới vào ngày 1 hằng tháng.',
  fileStorage: 'Dung lượng lưu tệp',
  storageHint: 'Khi đầy, các tệp cũ nhất sẽ bị xóa để lấy chỗ.',
  limits: 'Giới hạn',
  rateLimit: (perMinute) => (perMinute ? `Tối đa ${perMinute} tin nhắn mỗi phút` : 'Không giới hạn số tin nhắn mỗi phút'),
  replyLimit: (tokens) => (tokens ? `Câu trả lời dài tối đa ${number(tokens, 'vi-VN')} token` : 'Độ dài câu trả lời tùy theo từng mô hình'),
  modelsAllowed: 'Các mô hình bạn được dùng',
  yourData: 'Dữ liệu của bạn',
  exportChats: 'Xuất toàn bộ cuộc trò chuyện',
  exportHint: 'Tải mọi cuộc trò chuyện về trong một tệp JSON. Ảnh đính kèm không được xuất theo.',
  exportAction: 'Xuất',
  exporting: (done, total) => `Đang xuất ${done}/${total}…`,
  noChatsYet: 'Chưa có cuộc trò chuyện nào.',
  deleteAllChats: 'Xóa toàn bộ cuộc trò chuyện',
  deleteAllHint: 'Xóa mọi cuộc trò chuyện cùng các tệp kèm theo khỏi máy chủ. Không thể hoàn tác.',
  deleteAllAction: 'Xóa tất cả',
  deleteAllConfirm: (count) => `Có, xóa vĩnh viễn ${count} cuộc trò chuyện`,
  deleting: (done, total) => `Đang xóa ${done}/${total}…`,
  deletedAll: 'Đã xóa toàn bộ cuộc trò chuyện.',
  appSection: 'Ứng dụng',
  installApp: 'Cài đặt parley',
  installHint: 'Đưa parley ra màn hình chính và mở như mọi ứng dụng khác.',
  installButton: 'Cài đặt',
  installed: 'Đã cài đặt',
  installManual: 'Trong Safari, chạm nút Chia sẻ rồi chọn "Thêm vào Màn hình chính".',
  shortcuts: 'Phím tắt',
  shortcutSend: 'Gửi tin nhắn',
  shortcutNewLine: 'Xuống dòng',
  shortcutStop: 'Dừng câu trả lời',
  shortcutNewChat: 'Bắt đầu cuộc trò chuyện mới',

  // ---- xử lý tệp bằng mã lệnh ----
  workOnFiles: 'Xử lý tệp',
  workOnFilesHint: 'AI sẽ mở các tệp này bằng mã lệnh và có thể trả lại cho bạn tệp mới. Tệp được gửi nguyên bản đến nhà cung cấp AI và bị xóa tại đó khi xong việc.',
  workingOnFiles: 'Đang xử lý tệp của bạn…',
  stepsTaken: (n) => `Các bước đã làm: ${n}`,
  download: (name) => `Tải ${name} về`,
  needsClaude: (name) => `${name} chỉ xử lý được ở dạng tệp, và việc đó cần mô hình Claude. Hãy chọn một mô hình Claude rồi đính kèm lại.`,
  jobTooBig: 'Tổng dung lượng các tệp này quá lớn để xử lý (giới hạn là 12 MB).',
  fileGone: 'Tệp đó không còn được lưu.',
  attachAgain: 'Các tệp của tin nhắn đó không còn ở đây. Tệp chỉ được gửi một lần và không được giữ lại. Hãy đính kèm lại trong tin nhắn mới.',

  // ---- menu của ô soạn tin: nghiên cứu và tạo ảnh ----
  addMenu: 'Thêm tệp và công cụ',
  attachHint: 'Tài liệu, bảng tính, hình ảnh',
  deepResearch: 'Nghiên cứu sâu',
  deepResearchHint: 'Tìm kiếm trên web và trả lời kèm nguồn',
  needsClaudeModel: 'Chưa dùng được với mô hình này',
  createImage: 'Tạo ảnh',
  createImageHint: 'Mô tả bức ảnh bạn muốn và nhận ảnh',
  imageNoAttachments: 'Hãy gỡ tệp đính kèm trước',
  turnOff: (name) => `Tắt ${name}`,
  imagePlaceholder: 'Mô tả bức ảnh bạn muốn',
  researchPlaceholder: 'Bạn muốn tìm hiểu điều gì?',
  busyWith: { files: 'Đang xử lý tệp của bạn…', search: 'Đang tìm kiếm trên web…', image: 'Đang tạo ảnh…' },
  sources: 'Nguồn tham khảo',
  imageFailed: 'Không tạo được ảnh.',
};

export const DICTIONARIES: Record<Language, Strings> = { vi, en };

const STORAGE_KEY = 'parley.language';
const DEFAULT: Language = 'vi';

function saved(): Language {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    return value === 'en' || value === 'vi' ? value : DEFAULT;
  } catch {
    return DEFAULT; // no storage (tests, private modes)
  }
}

let current: Language = saved();
const listeners = new Set<() => void>();
const mark = () => {
  if (typeof document !== 'undefined') document.documentElement.lang = current;
};
mark();

export const language = (): Language => current;

/** The current language's text, for code outside React (errors raised while reading files, and so on). */
export const strings = (): Strings => DICTIONARIES[current];

export function setLanguage(next: Language): void {
  if (next === current) return;
  current = next;
  try {
    localStorage.setItem(STORAGE_KEY, next);
  } catch {
    // not saved; still applies for this visit
  }
  mark();
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** The current language's text, for components. They redraw when the language changes. */
export function useStrings(): Strings {
  return DICTIONARIES[useSyncExternalStore(subscribe, language)];
}

export function useLanguage(): Language {
  return useSyncExternalStore(subscribe, language);
}
