# T-English v6.0 — AI & MCP English Learning Super App (macOS & iPhone)

Ứng dụng học tiếng Anh đa nền tảng chạy song song trên **macOS (AppKit + NSVisualEffectView + WKWebView + Native Desktop HUD + Global Hotkey `⌥⌘T` + `tenglish://` URL Scheme)** và **iPhone (iOS Capacitor + PWA)**, tuân thủ thiết kế **Minimal Specular Liquid Glass (macOS Tahoe 26)** — nền phẳng trung tính (`#0C0E14` / `#F4F5F8`), không dùng CSS gradient, tích hợp giọng đọc **Hybrid EN + VieNeu-TTS 48kHz**, **SSE Streaming AI** và **Local MCP Server v6 hai chiều (23 Tools)**.

## Bản 6.0

- **Real-Time Streaming AI (SSE)**: Hỗ trợ stream token trực tiếp qua native macOS `NSURLSessionDataDelegate` (`tenglish-http-stream`) & browser `ReadableStream` trong **AI Roleplay** và **Writing Band 8.5 Rewrite** kèm nút dừng tức thì.
- **Native macOS Power Features & Bảo mật**: Phím tắt toàn hệ thống **`⌥⌘T`** bật/tắt Menu Bar Quick Lookup từ mọi ứng dụng; custom URL scheme **`tenglish://lookup?word=...`**, **`tenglish://review`**, **`tenglish://add?word=...&meaning=...`**; `WKNavigationDelegate` & CSP nội bộ; ép **HTTPS-only** cho cloud AI hosts, cắt credential headers khi cross-origin redirect, giới hạn kích thước proxy (16MB audio / 4MB JSON); Vocab HUD chống trùng tọa độ + banner Đúng/Sai + Reduce Transparency + màn hình theo con trỏ chuột; ghi âm `AVAudioEngine` đơn luồng đo F0 pitch & phát lại A/B không xung đột mic.
- **Core Lexicon 834 từ & Luyện tập mới**: Mở rộng từ điển lõi lên **834 từ học thuật/kỹ thuật B1–C2** (tách riêng chunk `data-lexicon`), bổ sung **FSRS Auto Dictation** (nghe chép tự động từ thẻ đến hạn/hay quên), **Bilingual Audio Commute Mode** trong Mini Dock (EN từ → EN ví dụ → VI nghĩa tự động chuyển thẻ), và quản lý xóa bài đọc/kịch bản/Memory Ledger trực tiếp trên UI.
- **T-English MCP Server v6.0 (`23 Tools · 6 Resources · 4 Prompts`)**: Đầy đủ MCP `annotations` (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`), thêm 7 tool mới (`edit_flashcard`, `delete_flashcard`, `export_anki_csv`, `list_decks`, `search_dictionary`, `speak_text`, `update_vocab_notifications`), đồng bộ 20 collocation Ludwig & 12 gốc từ Membean, xuất/nhập lossless 12 cột CSV (`Translation_VI`, `Nuance`).

## Nổi Bật Hệ Sinh Thái Tính Năng
1. **Command Center Dashboard**: Hero Bento bất đối xứng, vòng tiến độ ngày, thẻ **Từ vựng khoảnh khắc** (ưu tiên độ nhớ thấp nhất), **Known Words**, **Khiên bảo vệ chuỗi học (Streak Shield)**, bản đồ Radar 6 kỹ năng CEFR, dự báo FSRS 14 ngày (tính cả thẻ bury sang ngày mai), Heatmap 365 ngày & Ma trận 44 âm vị IPA.
2. **CEFR Curriculum (10 Units A1–C2), Smart Review & Phrasal Verbs Vault**: Bài kiểm tra xếp lớp 12 câu (`A1 → C2`), **10 Unit Ngữ pháp–Giao tiếp**, **Smart Review (Ôn Lỗi Yếu từ Memory Ledger kèm đánh dấu xong & xóa)**, chống cộng trùng XP & **Kho 24 Phrasal Verbs / Business & Tech Idioms bản xứ**.
3. **Shadowing IPA, 5-Pillar Prosody Analyzer & Speed Ladder**: **Free-Speech 5-Pillar Prosody Analyzer** (WPM, từ đệm, tỷ lệ ngắt nghỉ, phát hiện rớt âm cuối `-s/-ed`, F0 pitch thực, phát lại A/B & **4-Band IELTS Speaking**), sơ đồ khoang miệng SVG động (`VocalTractSVG`), **15+ cặp Minimal Pairs**, Voice Mirror A/B & **Speed Ladder (`0.75x → 0.9x → 1.0x → 1.15x`)**.
4. **AI Roleplay, Speak Pattern Drills & Bilingual Rescue**: 12+ kịch bản A1–C1 + tự tạo/xóa tình huống, **SSE Streaming AI**, **12 Speak Pattern Drills**, **Bilingual Rescue**, **End-of-Session Roleplay Scorecard**, 3-Star Missions, Live Call hands-free ổn định nhiều lượt, Long-Term Memory Ledger, **40+ quy tắc ngữ pháp offline** và **6 AI Engines / 12 Cloud AI Hosts** (`Built-in Offline`, `OpenAI gpt-4.1-mini`, `Gemini 2.5 Flash`, `Claude Sonnet 4.6`, `OpenAI-Compatible Gateway / agy-forge / LM Studio / OpenRouter / DeepSeek / Groq / Mistral / xAI / Together / Fireworks / Cerebras / Perplexity`, `Ollama`).
5. **IELTS Writing, 4-Tone Style X-Ray & Streaming Band 8.5 Rewrite**: Chấm điểm 4 tiêu chí IELTS, **4 chế độ giọng văn**, **Style X-Ray**, **Lịch sử bản sửa & khôi phục 1 chạm**, **Live Streaming Band 8.5 Rewrite**, biểu đồ Task 1 & tìm kiếm ngữ cảnh Ludwig (`*` / `vs`).
6. **FSRS v5 Pro, True Retention, Leeches & Lossless Anki CSV/TSV Suite**: 54+ thẻ A1–C2 kèm YouGlish US/UK/AUS, **True Retention Analytics**, lọc **Leeches**, **Suspend / Bury** ở cả Danh sách & Lưới, xác nhận xóa hàng loạt, chọn bộ thẻ đích, **Undo FSRS**, **nhập/xuất lossless 12 cột Anki CSV/TSV** (`Translation_VI`, `Nuance`), AI Auto-Fill, Bulk Import, **Quiz Sprint + Ghép cặp tốc độ (5-Minute Match Sprint)**, Gốc từ Membean & **Native macOS Desktop HUD v6** (4 mức chấm + **WordBit 4-Choice Quiz**).
7. **Engoo 5-Step LingQ Reader, SRT/WebVTT & Qwerty Lab (LCS + FSRS Auto Dictation)**: 8+ bài đọc A1–C2 + nhập/xóa bài tùy chỉnh, **thanh độ dễ hiểu LingQ i+1 (%)**, **Page-Turn Known**, **nhập phụ đề `.srt` / `.vtt`**, **Karaoke Mode**, **Shift+Click Multi-Word Phrase Mining**, **Qwerty Lab** (Typing Zen + DailyDictation LCS + **FSRS Auto Dictation**) & **Bilingual Audio Commute Mode** trong Mini Dock.
8. **Hiệu năng & Native macOS Bridge v6**: Tách `data-lexicon` chunk (834 từ), cô lập nhịp TTS khỏi root `App`, `useDeferredValue`, **Audio Prefetcher** VieNeu 48kHz (tự dò cổng `8766 -> 8765 -> 8000` & nghe thử từng giọng), **POSIX lockfile + chống ghi đè `updatedAt` + xác nhận giao nhận MCP inbox**, allowlist HTTPS-only chặn SSRF, **Global Hotkey `⌥⌘T`**, **`tenglish://` URL Scheme**, **Clipboard Quick-Mine (`⌘⇧V`)**, **Menu Bar Popover**, **`⌘K` Command Palette** & bảng phím tắt `?`.
9. **T-English Local MCP Server v6 (`mcp-server/t-english-mcp.mjs`)**: Chuẩn JSON-RPC 2.0 over stdio với **23 tools (có MCP annotations), 6 resources, 4 prompts**, đồng bộ hai chiều an toàn khóa POSIX với `/Applications/T-English.app` qua `~/Library/Application Support/T-English/{mcp-state.json, mcp-inbox/}`.

## Kết Nối MCP (Antigravity / Claude Desktop / Cursor / Codex)

```json
{
  "mcpServers": {
    "t-english": {
      "command": "node",
      "args": ["/Applications/T-English.app/Contents/Resources/mcp-server/t-english-mcp.mjs"]
    }
  }
}
```

## Cài đặt, Kiểm thử & Build macOS

```bash
# Cài dependencies
npm install

# Chạy dev server
npm run dev

# Chạy toàn bộ unit/integration/native tests
npm test

# Chạy MCP Server qua stdio
npm run mcp

# Đóng gói & nâng cấp trực tiếp /Applications/T-English.app
npm run build:macos
```
