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
  signOutHint: 'Signing out removes your sign-in key and your encryption key from this browser. Your chats stay on the server, encrypted.',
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
  exportHint: 'Downloads every chat, decrypted, in one JSON file. The file is not encrypted, so keep it safe. Attached images are not included.',
  exportAction: 'Export',
  exporting: (done: number, total: number) => `Exporting ${done} of ${total}…`,
  noChatsYet: 'There are no chats yet.',
  deleteAllChats: 'Delete all chats',
  deleteAllHint: 'Removes every chat and its files from the server. This cannot be undone.',
  deleteAllAction: 'Delete all',
  deleteAllConfirm: (count: number) => (count === 1 ? 'Yes, delete my 1 chat for good' : `Yes, delete all ${count} chats for good`),
  deleting: (done: number, total: number) => `Deleting ${done} of ${total}…`,
  deletedAll: 'All chats have been deleted.',
  shortcuts: 'Keyboard shortcuts',
  shortcutSend: 'Send a message',
  shortcutNewLine: 'Start a new line',
  shortcutStop: 'Stop a reply',
  shortcutNewChat: 'Start a new chat',

  // ---- encryption ----
  protectTitle: 'Protect your chats',
  protectIntro: 'Your chats and files are encrypted on this device before they are stored. Nobody else can read them, not even whoever runs this server.',
  protectLimits: 'Messages still pass through the server on their way to the AI model, which has to read them to answer.',
  passphrase: 'Encryption passphrase',
  passphraseAgain: 'Type it again',
  passphraseHint: (min: number) => `At least ${min} characters. It is separate from your sign-in key, and nobody can reset it for you.`,
  passphraseTooShort: (min: number) => `Use at least ${min} characters.`,
  passphrasesDiffer: 'The two passphrases do not match.',
  turnOnEncryption: 'Turn on encryption',
  settingUp: 'Setting up…',
  recoveryTitle: 'Save your recovery code',
  recoveryIntro: 'If you forget your passphrase, this code is the only other way to open your chats. Keep it somewhere safe and private. It is shown only once.',
  recoveryLoseBoth: 'If you lose both the passphrase and this code, your chats cannot be recovered by anyone.',
  copy: 'Copy',
  recoverySaved: 'I have saved my recovery code',
  continue: 'Continue',
  unlockTitle: 'Unlock your chats',
  unlockIntro: 'Enter your encryption passphrase to read your chats on this device.',
  unlock: 'Unlock',
  unlocking: 'Unlocking…',
  rememberDevice: 'Remember on this device',
  rememberHint: 'Leave this off on a shared computer.',
  wrongPassphrase: 'That passphrase is not right.',
  useRecovery: 'Forgot it? Use your recovery code',
  usePassphrase: 'Use my passphrase instead',
  recoveryCode: 'Recovery code',
  newPassphrase: 'New passphrase',
  wrongRecovery: 'That recovery code is not right.',
  resetAndUnlock: 'Set passphrase and unlock',
  migrating: (done: number, total: number) => `Encrypting your earlier chats: ${done} of ${total}…`,
  keyRecordDamaged: 'The encryption key stored for this account is damaged.',
  unreadableChat: 'A chat that could not be decrypted',
  unreadableMessage: 'This message could not be decrypted.',
  encryption: 'Encryption',
  encryptionOn: 'Your chats and files are encrypted on your devices. The server stores them but cannot read them.',
  changePassphrase: 'Change passphrase',
  currentPassphrase: 'Current passphrase',
  passphraseChanged: 'Passphrase changed.',
  lockDevice: 'Lock this device',
  lockDeviceHint: 'Forgets the key on this device. You will need your passphrase to open your chats here again.',
  lock: 'Lock',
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
  signOutHint: 'Đăng xuất sẽ xóa khóa đăng nhập và khóa mã hóa khỏi trình duyệt này. Các cuộc trò chuyện vẫn nằm trên máy chủ, ở dạng đã mã hóa.',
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
  exportHint: 'Tải mọi cuộc trò chuyện, đã giải mã, về trong một tệp JSON. Tệp này không được mã hóa nên hãy giữ cẩn thận. Ảnh đính kèm không được xuất theo.',
  exportAction: 'Xuất',
  exporting: (done, total) => `Đang xuất ${done}/${total}…`,
  noChatsYet: 'Chưa có cuộc trò chuyện nào.',
  deleteAllChats: 'Xóa toàn bộ cuộc trò chuyện',
  deleteAllHint: 'Xóa mọi cuộc trò chuyện cùng các tệp kèm theo khỏi máy chủ. Không thể hoàn tác.',
  deleteAllAction: 'Xóa tất cả',
  deleteAllConfirm: (count) => `Có, xóa vĩnh viễn ${count} cuộc trò chuyện`,
  deleting: (done, total) => `Đang xóa ${done}/${total}…`,
  deletedAll: 'Đã xóa toàn bộ cuộc trò chuyện.',
  shortcuts: 'Phím tắt',
  shortcutSend: 'Gửi tin nhắn',
  shortcutNewLine: 'Xuống dòng',
  shortcutStop: 'Dừng câu trả lời',
  shortcutNewChat: 'Bắt đầu cuộc trò chuyện mới',

  // ---- mã hóa ----
  protectTitle: 'Bảo vệ các cuộc trò chuyện',
  protectIntro: 'Các cuộc trò chuyện và tệp của bạn được mã hóa ngay trên thiết bị này trước khi lưu. Không ai khác đọc được, kể cả người quản trị máy chủ.',
  protectLimits: 'Tin nhắn vẫn đi qua máy chủ để đến mô hình AI, vì mô hình phải đọc mới trả lời được.',
  passphrase: 'Mật khẩu mã hóa',
  passphraseAgain: 'Nhập lại lần nữa',
  passphraseHint: (min) => `Ít nhất ${min} ký tự. Mật khẩu này tách biệt với khóa đăng nhập, và không ai có thể đặt lại giúp bạn.`,
  passphraseTooShort: (min) => `Hãy dùng ít nhất ${min} ký tự.`,
  passphrasesDiffer: 'Hai mật khẩu không khớp nhau.',
  turnOnEncryption: 'Bật mã hóa',
  settingUp: 'Đang thiết lập…',
  recoveryTitle: 'Lưu mã khôi phục của bạn',
  recoveryIntro: 'Nếu quên mật khẩu mã hóa, mã này là cách duy nhất còn lại để mở các cuộc trò chuyện. Hãy cất ở nơi an toàn và riêng tư. Mã chỉ hiển thị một lần.',
  recoveryLoseBoth: 'Nếu mất cả mật khẩu lẫn mã này thì không ai khôi phục được các cuộc trò chuyện của bạn.',
  copy: 'Sao chép',
  recoverySaved: 'Tôi đã lưu mã khôi phục',
  continue: 'Tiếp tục',
  unlockTitle: 'Mở khóa các cuộc trò chuyện',
  unlockIntro: 'Nhập mật khẩu mã hóa để đọc các cuộc trò chuyện trên thiết bị này.',
  unlock: 'Mở khóa',
  unlocking: 'Đang mở khóa…',
  rememberDevice: 'Ghi nhớ trên thiết bị này',
  rememberHint: 'Đừng bật trên máy tính dùng chung.',
  wrongPassphrase: 'Mật khẩu đó không đúng.',
  useRecovery: 'Quên mật khẩu? Dùng mã khôi phục',
  usePassphrase: 'Dùng mật khẩu mã hóa',
  recoveryCode: 'Mã khôi phục',
  newPassphrase: 'Mật khẩu mã hóa mới',
  wrongRecovery: 'Mã khôi phục đó không đúng.',
  resetAndUnlock: 'Đặt mật khẩu và mở khóa',
  migrating: (done, total) => `Đang mã hóa các cuộc trò chuyện cũ: ${done}/${total}…`,
  keyRecordDamaged: 'Khóa mã hóa lưu cho tài khoản này đã bị hỏng.',
  unreadableChat: 'Cuộc trò chuyện không giải mã được',
  unreadableMessage: 'Không giải mã được tin nhắn này.',
  encryption: 'Mã hóa',
  encryptionOn: 'Các cuộc trò chuyện và tệp được mã hóa trên thiết bị của bạn. Máy chủ lưu giữ nhưng không đọc được.',
  changePassphrase: 'Đổi mật khẩu mã hóa',
  currentPassphrase: 'Mật khẩu hiện tại',
  passphraseChanged: 'Đã đổi mật khẩu mã hóa.',
  lockDevice: 'Khóa thiết bị này',
  lockDeviceHint: 'Xóa khóa mã hóa khỏi thiết bị này. Bạn sẽ cần mật khẩu mã hóa để mở lại các cuộc trò chuyện tại đây.',
  lock: 'Khóa',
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
