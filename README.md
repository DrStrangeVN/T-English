# T-English v5.1 — AI & MCP English Learning Super App (macOS & iPhone)

Ứng dụng học tiếng Anh đa nền tảng chạy song song trên **macOS (AppKit + NSVisualEffectView + WKWebView + Native Desktop HUD)** và **iPhone (iOS Capacitor + PWA)**, tuân thủ thiết kế **Minimal Specular Liquid Glass (macOS Tahoe 26)** — nền phẳng trung tính (`#0C0E14` / `#F4F5F8`), không dùng CSS gradient, tích hợp giọng đọc **Hybrid EN + VieNeu-TTS 48kHz** và **Local MCP Server v5 hai chiều**.

## Bản 5.1

- Quiz Sprint theo bộ thẻ, tối đa 10 câu. Ôn theo lịch chỉ chấm thẻ mới hoặc đến hạn. Sai 7 ngày, Hay quên và luyện lại câu sai giữ nguyên XP và lịch FSRS.
- Đồng bộ theo thời điểm lưu giữa cửa sổ chính và menu bar. Có cảnh báo nếu cả hai kho lưu trữ đều lỗi, xem trước bản sao trước khi thay hồ sơ và giữ cấu hình AI, giọng đọc của máy khi nhập.
- Lịch ôn tự làm mới lúc thẻ đến hạn và qua nửa đêm. Lệnh hoãn nhắc từ 10 phút được lưu qua lần mở app tiếp theo, vẫn áp dụng giờ im lặng và hạn mức ngày.
- Bản dựng macOS được kiểm tra chữ ký trước khi thay app. Nếu bước thay thế gặp lỗi, trình cài đặt khôi phục bản cũ.

## Nổi Bật Hệ Sinh Thái Tính Năng
1. **Command Center Dashboard**: Hero Bento bất đối xứng, vòng tiến độ ngày, thẻ **Từ vựng khoảnh khắc**, **Known Words**, **Khiên bảo vệ chuỗi học (Streak Shield)**, bản đồ Radar 6 kỹ năng CEFR, dự báo FSRS 14 ngày, Heatmap 365 ngày & Ma trận 44 âm vị IPA (lazy-computed để giữ tốc độ render tức thì).
2. **CEFR Curriculum (10 Units A1–C2), Smart Review & Phrasal Verbs Vault**: Bài kiểm tra xếp lớp 12 câu (`A1 → C2`), **10 Unit Ngữ pháp–Giao tiếp**, **Smart Review (Ôn Lỗi Yếu từ Memory Ledger)**, chống cộng trùng XP & **Kho 24 Phrasal Verbs / Business & Tech Idioms bản xứ** hỗ trợ đọc song ngữ và lưu 1 chạm sang FSRS.
3. **Shadowing IPA, 5-Pillar Prosody Analyzer & Speed Ladder**: **Free-Speech 5-Pillar Prosody Analyzer** (nhịp nói WPM, mật độ từ đệm, tỷ lệ ngắt nghỉ, phát hiện rớt âm cuối `-s/-ed`, collocation tự nhiên & chấm **4-Band IELTS Speaking**), sơ đồ khoang miệng SVG động (`VocalTractSVG`), **15+ cặp Minimal Pairs**, Voice Mirror A/B, **Luyện 3 âm yếu nhất tự động**, **Speed Ladder (`0.75x → 0.9x → 1.0x → 1.15x`)** & stress-aware Pitch Contour $F_0$.
4. **AI Roleplay, Speak Pattern Drills & Bilingual Rescue**: 12+ kịch bản A1–C1 + tự tạo tình huống, **12 Speak Pattern Drills** (3 bước Model → Guided Swap → Free Recall + Combo), **Bilingual Rescue** (gõ tiếng Việt → gợi ý Casual + C1/IELTS 8.0), **End-of-Session Roleplay Scorecard**, 3-Star Missions, Live Call, Long-Term Memory Ledger, **40 quy tắc ngữ pháp offline** và **6 AI Engines / 12 Cloud AI Hosts** (`Built-in Offline`, `OpenAI`, `Gemini`, `Claude`, `OpenAI-Compatible Gateway / agy-forge / LM Studio / OpenRouter / DeepSeek / Groq / Mistral / xAI / Together / Fireworks / Cerebras / Perplexity`, `Ollama`) kèm nạp danh sách Model tự động & đo độ trễ kết nối thực.
5. **IELTS Writing, 4-Tone Style X-Ray & Iterative Revision Delta**: Chấm điểm 4 tiêu chí IELTS (`Task Response, Coherence, Lexical, Grammar`), **4 chế độ giọng văn** (`IELTS Academic`, `Business Email`, `Tech RFC`, `Conversational`), **Style X-Ray** (passive voice %, Flesch-Kincaid grade, wordiness flags, phân bổ CEFR), **Lịch sử bản sửa & khôi phục 1 chạm**, **AI Band 8.5 Rewrite**, biểu đồ Task 1 & tìm kiếm ngữ cảnh Ludwig (`*` / `vs`).
6. **FSRS v5 Pro, True Retention, Leeches & Anki CSV/TSV Suite**: 54+ thẻ A1–C2 kèm YouGlish US/UK/AUS, **True Retention Analytics** (Young vs Mature, nhắc `Hard ≠ Again`), lọc **Leeches**, **Suspend / Bury**, **Undo FSRS** hoàn tác đồng bộ XP/phút/lịch sử ôn, **nhập/xuất RFC-4180 Anki CSV/TSV** giữ trọn metadata, AI Auto-Fill, Bulk Import, **Quiz Sprint + Ghép cặp tốc độ (5-Minute Match Sprint)**, Gốc từ Membean & **Native macOS Desktop HUD v5** (4 mức chấm `Again/Hard/Good/Easy` + chế độ **WordBit 4-Choice Quiz**).
7. **Engoo 5-Step LingQ Reader, SRT/WebVTT & Qwerty Dictation (LCS)**: 8+ bài đọc A1–C2, **thanh độ dễ hiểu LingQ i+1 (%)**, **Page-Turn Known**, **nhập phụ đề `.srt` / `.vtt` kèm timestamp**, **Karaoke Mode**, **Shift+Click Multi-Word Phrase Mining**, **Hỏi AI sắc thái ngữ cảnh**, phím tắt `A`/`S`/`D`, Grammar X-Ray & **Qwerty Lab** dùng thuật toán căn chỉnh từ **DP/LCS** chống lệch dây chuyền.
8. **Hiệu năng & Native macOS Bridge v5**: Tách data chunks, `useDeferredValue`, **Audio Prefetcher** cho VieNeu 48kHz, **POSIX lockfile + chống ghi đè `updatedAt` + xác nhận giao nhận MCP inbox**, allowlist URL nghiêm ngặt chặn SSRF, **Clipboard Quick-Mine (`⌘⇧V` ngoài ô nhập liệu)**, **Menu Bar Popover** tích hợp tra từ nhanh, **macOS Native Edit Menu (`⌘C/⌘V/⌘X/⌘A/⌘Z`)**, **`⌘K` Command Palette** & bảng phím tắt `?`.
9. **T-English Local MCP Server v5 (`mcp-server/t-english-mcp.mjs`)**: Chuẩn JSON-RPC 2.0 over stdio với **16 tools, 6 resources, 4 prompts**, đồng bộ hai chiều an toàn khóa POSIX không race condition với `/Applications/T-English.app` qua `~/Library/Application Support/T-English/{mcp-state.json, mcp-inbox/}` (được đóng gói sẵn bên trong app bundle).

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
