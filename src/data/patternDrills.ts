/**
 * Speak Pattern Drills (12 High-Impact Native / IELTS / Business / Tech Phrase Frames)
 * 3 progressive steps per frame: 1) Model Shadow -> 2) Guided Swap -> 3) Free Production
 */

export interface PatternDrillStep {
  stage: 'model' | 'swap' | 'free';
  labelVi: string;
  promptVi: string;
  targetExample: string;
  requiredChunks: string[];
  hintEn: string;
}

export interface PatternDrillFrame {
  id: string;
  category: 'IELTS Speaking' | 'Tech & Work' | 'Daily Native' | 'Business';
  cefr: 'B1' | 'B2' | 'C1' | 'C2';
  frame: string;
  meaningVi: string;
  steps: [PatternDrillStep, PatternDrillStep, PatternDrillStep];
}

export const PATTERN_DRILLS: PatternDrillFrame[] = [
  {
    id: 'pd-1',
    category: 'Tech & Work',
    cefr: 'B2',
    frame: 'The tradeoff here is that [benefit], while [cost].',
    meaningVi: 'Diễn đạt sự đánh đổi kỹ thuật hoặc quyết định sản phẩm một cách mạch lạc.',
    steps: [
      {
        stage: 'model',
        labelVi: 'Bước 1 · Nhắc lại câu mẫu (Model)',
        promptVi: 'Đọc hoặc gõ chuẩn khung câu mẫu để tạo phản xạ miệng.',
        targetExample: 'The tradeoff here is that caching reduces latency, while it complicates invalidation.',
        requiredChunks: ['tradeoff', 'while'],
        hintEn: 'The tradeoff here is that caching reduces latency, while it complicates invalidation.',
      },
      {
        stage: 'swap',
        labelVi: 'Bước 2 · Hoán đổi ngữ cảnh (Guided Swap)',
        promptVi: 'Thay nội dung: "microservices dễ mở rộng (scale independently), nhưng khó debug (harder to debug)".',
        targetExample: 'The tradeoff here is that microservices scale independently, while they are harder to debug.',
        requiredChunks: ['tradeoff', 'while', 'debug'],
        hintEn: 'The tradeoff here is that microservices scale independently, while they are harder to debug.',
      },
      {
        stage: 'free',
        labelVi: 'Bước 3 · Tự sản xuất câu của bạn (Free Production)',
        promptVi: 'Dùng khung "The tradeoff here is that ... while ..." cho một lựa chọn thực tế trong công việc/cuộc sống của bạn.',
        targetExample: 'The tradeoff here is that remote work saves commute time, while spontaneous collaboration takes more effort.',
        requiredChunks: ['tradeoff', 'while'],
        hintEn: 'The tradeoff here is that [your benefit], while [your cost].',
      },
    ],
  },
  {
    id: 'pd-2',
    category: 'IELTS Speaking',
    cefr: 'C1',
    frame: 'It really boils down to [core factor] rather than [surface factor].',
    meaningVi: 'Quy vấn đề phức tạp về bản chất cốt lõi — cực tự nhiên trong IELTS Part 3.',
    steps: [
      {
        stage: 'model',
        labelVi: 'Bước 1 · Nhắc lại câu mẫu (Model)',
        promptVi: 'Nói trôi chảy cụm nối âm "boils down to" (/bɔɪlz daʊn tə/).',
        targetExample: 'It really boils down to daily consistency rather than occasional cramming.',
        requiredChunks: ['boils down to', 'rather than'],
        hintEn: 'It really boils down to daily consistency rather than occasional cramming.',
      },
      {
        stage: 'swap',
        labelVi: 'Bước 2 · Hoán đổi ngữ cảnh (Guided Swap)',
        promptVi: 'Hoán đổi sang chủ đề chất lượng sản phẩm: "trải nghiệm người dùng (user experience) thay vì số lượng tính năng (feature count)".',
        targetExample: 'It really boils down to user experience rather than feature count.',
        requiredChunks: ['boils down to', 'rather than', 'experience'],
        hintEn: 'It really boils down to user experience rather than feature count.',
      },
      {
        stage: 'free',
        labelVi: 'Bước 3 · Tự sản xuất câu của bạn (Free Production)',
        promptVi: 'Nói về yếu tố quyết định thành công khi học ngoại ngữ hoặc làm việc nhóm.',
        targetExample: 'It really boils down to active recall rather than passive reading.',
        requiredChunks: ['boils down to'],
        hintEn: 'It really boils down to [core factor] rather than [less important factor].',
      },
    ],
  },
  {
    id: 'pd-3',
    category: 'Business',
    cefr: 'B2',
    frame: 'To put it bluntly, [direct point], so we should [action].',
    meaningVi: 'Nói thẳng vào trọng tâm một cách chuyên nghiệp và kèm giải pháp.',
    steps: [
      {
        stage: 'model',
        labelVi: 'Bước 1 · Nhắc lại câu mẫu (Model)',
        promptVi: 'Nhấn mạnh nhẹ vào "bluntly" và hạ giọng ở cuối câu.',
        targetExample: 'To put it bluntly, our onboarding flow loses half our signups, so we should simplify step two.',
        requiredChunks: ['put it bluntly', 'should'],
        hintEn: 'To put it bluntly, our onboarding flow loses half our signups, so we should simplify step two.',
      },
      {
        stage: 'swap',
        labelVi: 'Bước 2 · Hoán đổi ngữ cảnh (Guided Swap)',
        promptVi: 'Đổi sang deadline: "timeline quá gấp (the timeline is too tight), nên ta cần cắt bớt scope (cut scope)".',
        targetExample: 'To put it bluntly, the timeline is too tight, so we should cut scope.',
        requiredChunks: ['put it bluntly', 'timeline'],
        hintEn: 'To put it bluntly, the timeline is too tight, so we should cut scope.',
      },
      {
        stage: 'free',
        labelVi: 'Bước 3 · Tự sản xuất câu của bạn (Free Production)',
        promptVi: 'Đưa ra một nhận xét thẳng thắn kèm đề xuất hành động.',
        targetExample: 'To put it bluntly, manual testing slows releases, so we should automate the smoke suite.',
        requiredChunks: ['put it bluntly'],
        hintEn: 'To put it bluntly, [issue], so we should [action].',
      },
    ],
  },
  {
    id: 'pd-4',
    category: 'Daily Native',
    cefr: 'B1',
    frame: 'I was wondering if you could [polite request].',
    meaningVi: 'Nhờ vả lịch sự chuẩn bản xứ thay vì "Can you..." khô cứng.',
    steps: [
      {
        stage: 'model',
        labelVi: 'Bước 1 · Nhắc lại câu mẫu (Model)',
        promptVi: 'Lướt nhẹ "was wondering if" liền mạch.',
        targetExample: 'I was wondering if you could walk me through the updated design.',
        requiredChunks: ['wondering if', 'could'],
        hintEn: 'I was wondering if you could walk me through the updated design.',
      },
      {
        stage: 'swap',
        labelVi: 'Bước 2 · Hoán đổi ngữ cảnh (Guided Swap)',
        promptVi: 'Nhờ dời lịch họp sang chiều mai (reschedule our meeting to tomorrow afternoon).',
        targetExample: 'I was wondering if you could reschedule our meeting to tomorrow afternoon.',
        requiredChunks: ['wondering if', 'reschedule'],
        hintEn: 'I was wondering if you could reschedule our meeting to tomorrow afternoon.',
      },
      {
        stage: 'free',
        labelVi: 'Bước 3 · Tự sản xuất câu của bạn (Free Production)',
        promptVi: 'Đặt một lời nhờ vả lịch sự bất kỳ cho đồng nghiệp hoặc bạn bè.',
        targetExample: 'I was wondering if you could review my pull request before lunch.',
        requiredChunks: ['wondering if'],
        hintEn: 'I was wondering if you could [action].',
      },
    ],
  },
  {
    id: 'pd-5',
    category: 'IELTS Speaking',
    cefr: 'C1',
    frame: 'That being said, we should not overlook [counterpoint].',
    meaningVi: 'Chuyển ý phản biện tinh tế ở mức Band 8.0+ thay cho "But".',
    steps: [
      {
        stage: 'model',
        labelVi: 'Bước 1 · Nhắc lại câu mẫu (Model)',
        promptVi: 'Nghỉ ngắn 0.3s sau "That being said".',
        targetExample: 'That being said, we should not overlook the privacy implications of cloud storage.',
        requiredChunks: ['that being said', 'overlook'],
        hintEn: 'That being said, we should not overlook the privacy implications of cloud storage.',
      },
      {
        stage: 'swap',
        labelVi: 'Bước 2 · Hoán đổi ngữ cảnh (Guided Swap)',
        promptVi: 'Đổi sang AI trong giáo dục: "không nên bỏ qua tư duy phản biện (critical thinking)".',
        targetExample: 'That being said, we should not overlook the importance of critical thinking.',
        requiredChunks: ['that being said', 'critical thinking'],
        hintEn: 'That being said, we should not overlook the importance of critical thinking.',
      },
      {
        stage: 'free',
        labelVi: 'Bước 3 · Tự sản xuất câu của bạn (Free Production)',
        promptVi: 'Dùng "That being said" để bổ sung một góc nhìn ngược lại cho bất kỳ chủ đề nào.',
        targetExample: 'That being said, we should not overlook long-term maintenance costs.',
        requiredChunks: ['that being said'],
        hintEn: 'That being said, we should not overlook [counterpoint].',
      },
    ],
  },
  {
    id: 'pd-6',
    category: 'Tech & Work',
    cefr: 'C1',
    frame: 'From an architectural standpoint, [approach] is far more resilient.',
    meaningVi: 'Mở đầu lập luận kỹ thuật sắc bén trong họp Architecture Review.',
    steps: [
      {
        stage: 'model',
        labelVi: 'Bước 1 · Nhắc lại câu mẫu (Model)',
        promptVi: 'Bật rõ âm /t/ cuối "standpoint" và /t/ cuối "resilient".',
        targetExample: 'From an architectural standpoint, local-first storage is far more resilient.',
        requiredChunks: ['standpoint', 'resilient'],
        hintEn: 'From an architectural standpoint, local-first storage is far more resilient.',
      },
      {
        stage: 'swap',
        labelVi: 'Bước 2 · Hoán đổi ngữ cảnh (Guided Swap)',
        promptVi: 'Đổi sang "hàng đợi bất đồng bộ (asynchronous queues)".',
        targetExample: 'From an architectural standpoint, asynchronous queues are far more resilient.',
        requiredChunks: ['standpoint', 'queues'],
        hintEn: 'From an architectural standpoint, asynchronous queues are far more resilient.',
      },
      {
        stage: 'free',
        labelVi: 'Bước 3 · Tự sản xuất câu của bạn (Free Production)',
        promptVi: 'Đánh giá một giải pháp kỹ thuật hoặc quy trình bằng khung "From a ... standpoint".',
        targetExample: 'From a security standpoint, allowlisting external hosts is far more resilient.',
        requiredChunks: ['standpoint'],
        hintEn: 'From a [domain] standpoint, [approach] is far more [adjective].',
      },
    ],
  },
  {
    id: 'pd-7',
    category: 'Business',
    cefr: 'B2',
    frame: 'Let us align on [goal] before we dive into [details].',
    meaningVi: 'Điều phối cuộc họp sắc gọn để cả nhóm thống nhất mục tiêu trước.',
    steps: [
      {
        stage: 'model',
        labelVi: 'Bước 1 · Nhắc lại câu mẫu (Model)',
        promptVi: 'Đọc nối âm "align on" và "dive into".',
        targetExample: 'Let us align on the launch criteria before we dive into implementation details.',
        requiredChunks: ['align on', 'dive into'],
        hintEn: 'Let us align on the launch criteria before we dive into implementation details.',
      },
      {
        stage: 'swap',
        labelVi: 'Bước 2 · Hoán đổi ngữ cảnh (Guided Swap)',
        promptVi: 'Đổi sang "ngân sách (the budget)" trước khi đi sâu vào "nhà cung cấp (vendor options)".',
        targetExample: 'Let us align on the budget before we dive into vendor options.',
        requiredChunks: ['align on', 'budget'],
        hintEn: 'Let us align on the budget before we dive into vendor options.',
      },
      {
        stage: 'free',
        labelVi: 'Bước 3 · Tự sản xuất câu của bạn (Free Production)',
        promptVi: 'Tự tạo câu mở đầu cuộc họp với "align on ... before we dive into ...".',
        targetExample: 'Let us align on user priorities before we dive into UI mockups.',
        requiredChunks: ['align on'],
        hintEn: 'Let us align on [goal] before we dive into [details].',
      },
    ],
  },
  {
    id: 'pd-8',
    category: 'Daily Native',
    cefr: 'B2',
    frame: 'I tend to [habit], especially when [trigger].',
    meaningVi: 'Diễn tả thói quen tự nhiên hơn nhiều so với lặp "I usually...".',
    steps: [
      {
        stage: 'model',
        labelVi: 'Bước 1 · Nhắc lại câu mẫu (Model)',
        promptVi: 'Nhấn mạnh vào "tend" và "especially".',
        targetExample: 'I tend to listen to English podcasts, especially when I commute in the morning.',
        requiredChunks: ['tend to', 'especially'],
        hintEn: 'I tend to listen to English podcasts, especially when I commute in the morning.',
      },
      {
        stage: 'swap',
        labelVi: 'Bước 2 · Hoán đổi ngữ cảnh (Guided Swap)',
        promptVi: 'Đổi sang "ghi chú ngắn (take brief notes)" khi "đọc tài liệu kỹ thuật (reading technical docs)".',
        targetExample: 'I tend to take brief notes, especially when reading technical docs.',
        requiredChunks: ['tend to', 'notes'],
        hintEn: 'I tend to take brief notes, especially when reading technical docs.',
      },
      {
        stage: 'free',
        labelVi: 'Bước 3 · Tự sản xuất câu của bạn (Free Production)',
        promptVi: 'Chia sẻ một thói quen thật của bạn bằng "I tend to ... especially when ...".',
        targetExample: 'I tend to review flashcards right before bed, especially when I have a busy day.',
        requiredChunks: ['tend to'],
        hintEn: 'I tend to [habit], especially when [situation].',
      },
    ],
  },
  {
    id: 'pd-9',
    category: 'IELTS Speaking',
    cefr: 'C2',
    frame: 'Not only does [X] [verb 1], but it also [verb 2].',
    meaningVi: 'Đảo ngữ C1/C2 giúp kéo điểm Grammatical Range lên Band 8.0–9.0.',
    steps: [
      {
        stage: 'model',
        labelVi: 'Bước 1 · Nhắc lại câu mẫu (Model)',
        promptVi: 'Chú ý đảo trợ động từ "does" lên trước chủ ngữ.',
        targetExample: 'Not only does shadowing sharpen pronunciation, but it also boosts listening speed.',
        requiredChunks: ['not only does', 'but it also'],
        hintEn: 'Not only does shadowing sharpen pronunciation, but it also boosts listening speed.',
      },
      {
        stage: 'swap',
        labelVi: 'Bước 2 · Hoán đổi ngữ cảnh (Guided Swap)',
        promptVi: 'Đổi sang "đạp xe (cycling)": "cải thiện sức khỏe (improves health)" và "giảm khí thải (cuts emissions)".',
        targetExample: 'Not only does cycling improve health, but it also cuts emissions.',
        requiredChunks: ['not only does', 'cycling'],
        hintEn: 'Not only does cycling improve health, but it also cuts emissions.',
      },
      {
        stage: 'free',
        labelVi: 'Bước 3 · Tự sản xuất câu của bạn (Free Production)',
        promptVi: 'Tự đặt 1 câu đảo ngữ với "Not only does/do ...".',
        targetExample: 'Not only does reading aloud build confidence, but it also reinforces vocabulary.',
        requiredChunks: ['not only'],
        hintEn: 'Not only does [subject] [verb], but it also [verb 2].',
      },
    ],
  },
  {
    id: 'pd-10',
    category: 'Business',
    cefr: 'C1',
    frame: 'We need to strike a delicate balance between [A] and [B].',
    meaningVi: 'Collocation chuẩn báo chí & executive để nói về cân bằng hai mục tiêu.',
    steps: [
      {
        stage: 'model',
        labelVi: 'Bước 1 · Nhắc lại câu mẫu (Model)',
        promptVi: 'Đọc trọn cụm "strike a delicate balance".',
        targetExample: 'We need to strike a delicate balance between shipping fast and keeping quality high.',
        requiredChunks: ['strike a', 'balance between'],
        hintEn: 'We need to strike a delicate balance between shipping fast and keeping quality high.',
      },
      {
        stage: 'swap',
        labelVi: 'Bước 2 · Hoán đổi ngữ cảnh (Guided Swap)',
        promptVi: 'Đổi sang "bảo mật (security)" và "tiện lợi (convenience)".',
        targetExample: 'We need to strike a delicate balance between security and convenience.',
        requiredChunks: ['balance between', 'security'],
        hintEn: 'We need to strike a delicate balance between security and convenience.',
      },
      {
        stage: 'free',
        labelVi: 'Bước 3 · Tự sản xuất câu của bạn (Free Production)',
        promptVi: 'Nói về hai yếu tố bạn cần cân bằng trong cuộc sống hoặc dự án hiện tại.',
        targetExample: 'We need to strike a delicate balance between deep work and rapid communication.',
        requiredChunks: ['balance between'],
        hintEn: 'We need to strike a delicate balance between [A] and [B].',
      },
    ],
  },
  {
    id: 'pd-11',
    category: 'Tech & Work',
    cefr: 'B2',
    frame: 'To mitigate the risk of [failure], we put [safeguard] in place.',
    meaningVi: 'Cấu trúc chuẩn cho Incident Postmortem & Risk Management.',
    steps: [
      {
        stage: 'model',
        labelVi: 'Bước 1 · Nhắc lại câu mẫu (Model)',
        promptVi: 'Bật rõ "mitigate" (/ˈmɪt.ɪ.ɡeɪt/) và "in place".',
        targetExample: 'To mitigate the risk of data loss, we put atomic file locks in place.',
        requiredChunks: ['mitigate', 'in place'],
        hintEn: 'To mitigate the risk of data loss, we put atomic file locks in place.',
      },
      {
        stage: 'swap',
        labelVi: 'Bước 2 · Hoán đổi ngữ cảnh (Guided Swap)',
        promptVi: 'Đổi sang "gián đoạn dịch vụ (outages)" → "giới hạn tốc độ (rate limiting)".',
        targetExample: 'To mitigate the risk of outages, we put rate limiting in place.',
        requiredChunks: ['mitigate', 'rate limiting'],
        hintEn: 'To mitigate the risk of outages, we put rate limiting in place.',
      },
      {
        stage: 'free',
        labelVi: 'Bước 3 · Tự sản xuất câu của bạn (Free Production)',
        promptVi: 'Nêu một biện pháp phòng ngừa rủi ro bằng "To mitigate the risk of ...".',
        targetExample: 'To mitigate the risk of regressions, we put automated integration tests in place.',
        requiredChunks: ['mitigate'],
        hintEn: 'To mitigate the risk of [problem], we put [solution] in place.',
      },
    ],
  },
  {
    id: 'pd-12',
    category: 'Daily Native',
    cefr: 'B2',
    frame: 'What caught my attention was [observation], which made me realize [insight].',
    meaningVi: 'Kể chuyện có chiều sâu (cleft sentence + mệnh đề quan hệ) chuẩn Speaking 7.5+.',
    steps: [
      {
        stage: 'model',
        labelVi: 'Bước 1 · Nhắc lại câu mẫu (Model)',
        promptVi: 'Nhấn nhịp vào "caught my attention" và "realize".',
        targetExample: 'What caught my attention was how calm the layout felt, which made me realize less is more.',
        requiredChunks: ['caught my attention', 'made me realize'],
        hintEn: 'What caught my attention was how calm the layout felt, which made me realize less is more.',
      },
      {
        stage: 'swap',
        labelVi: 'Bước 2 · Hoán đổi ngữ cảnh (Guided Swap)',
        promptVi: 'Đổi sang "giọng đọc bản xứ rõ ràng (how clear the native voice was)" → "luyện nghe mỗi ngày thực sự hiệu quả".',
        targetExample: 'What caught my attention was how clear the native voice was, which made me realize daily listening truly works.',
        requiredChunks: ['caught my attention', 'realize'],
        hintEn: 'What caught my attention was how clear the native voice was, which made me realize daily listening truly works.',
      },
      {
        stage: 'free',
        labelVi: 'Bước 3 · Tự sản xuất câu của bạn (Free Production)',
        promptVi: 'Kể lại một điều khiến bạn ấn tượng gần đây.',
        targetExample: 'What caught my attention was the speaker pace, which made me realize pauses add authority.',
        requiredChunks: ['caught my attention'],
        hintEn: 'What caught my attention was [detail], which made me realize [insight].',
      },
    ],
  },
];
