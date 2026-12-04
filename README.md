# T-English v4.0 — AI & MCP English Learning Super App (macOS & iPhone)

Ứng dụng học tiếng Anh đa nền tảng chạy song song trên **macOS (AppKit + NSVisualEffectView + WKWebView + Native Desktop HUD)** và **iPhone (iOS Capacitor + PWA)**, tuân thủ thiết kế **Minimal Specular Liquid Glass (macOS Tahoe 26)** — nền phẳng trung tính (`#0C0E14` / `#F4F5F8`), không dùng CSS gradient, tích hợp giọng đọc **Hybrid EN + VieNeu-TTS 48kHz** và **Local MCP Server hai chiều**.

## Nổi Bật Hệ Sinh Thái Tính Năng (v4.0)
1. **Command Center Dashboard**: Hero Bento bất đối xứng, vòng tiến độ ngày, thẻ **Từ vựng khoảnh khắc**, **Khiên bảo vệ chuỗi học (Streak Shield)**, bản đồ Radar 6 kỹ năng CEFR, dự báo FSRS 14 ngày, Heatmap 365 ngày & Ma trận 44 âm vị IPA (lazy-computed để giữ tốc độ render tức thì).
2. **CEFR Curriculum, Placement Test & Phrasal Verbs Vault**: Bài kiểm tra xếp lớp 12 câu (`A1 → C2`), cây 6 Unit Ngữ pháp–Giao tiếp, và **Kho 24 Phrasal Verbs & Business/Tech Idioms bản xứ** hỗ trợ đọc song ngữ & lưu 1 chạm sang FSRS.
3. **Shadowing IPA, Minimal Pairs & Speed Ladder**: Sơ đồ khoang miệng SVG động (`VocalTractSVG`), luyện **15+ cặp Minimal Pairs**, Voice Mirror A/B, **Luyện 3 âm yếu nhất tự động**, **Speed Ladder (`0.75x → 0.9x → 1.0x → 1.15x`)**, Pitch Contour $F_0$ & Connected Speech.
4. **AI Roleplay & 6 AI Providers**: 12+ kịch bản A1–C1 + tự tạo tình huống, 3-Star Missions, Live Call, Long-Term Memory Ledger và **6 AI Engines** (`Built-in Offline 24 quy tắc`, `OpenAI`, `Gemini`, `Claude`, `OpenAI-Compatible Gateway / agy-forge / LM Studio / OpenRouter / DeepSeek / Groq`, `Ollama`) kèm **Nạp danh sách Model tự động** & nút **Kiểm tra kết nối AI** đo độ trễ thực.
5. **IELTS Writing & Ludwig Context Studio**: Chấm điểm 4 tiêu chí IELTS (`Task Response, Coherence, Lexical, Grammar`), **20 quy tắc In-Line Diff**, **AI Band 8.5 Rewrite** áp dụng 1 chạm, biểu đồ Task 1 & tìm kiếm ngữ cảnh Ludwig (`*` / `vs`).
6. **FSRS v5, Speed Match Board, AI Auto-Fill & Bulk Import**: 54+ thẻ A1–C2 kèm YouGlish US/UK/AUS, **Tự điền AI / IPA**, **Nhập nhanh hàng loạt**, **Quiz Sprint + Ghép cặp tốc độ (Match Board)**, **Thông báo từ vựng tự động** (In-App + Native macOS Desktop HUD), Gốc từ Membean & xuất Anki CSV.
7. **Engoo 5-Step Dual-Sub Reader & Grammar X-Ray**: 8+ bài đọc A1–C2, phím tắt `A`/`S`/`D`, Popover `364px`, phân tích cú pháp sâu (Adverbial, Conditional, Relative, Passive Voice, Infinitive Purpose) & Retell kiểm tra tái sử dụng từ khóa.
8. **Hiệu năng & Trải nghiệm macOS Native**: Tách data chunks giảm 44% kích thước main bundle, `useDeferredValue` cho tìm kiếm mượt, **Audio Prefetcher** cho VieNeu 48kHz, **macOS Native Edit Menu (`⌘C/⌘V/⌘X/⌘A/⌘Z`)**, **`⌘K` tra từ điển tức thì** & bảng phím tắt `?`.
9. **T-English Local MCP Server (`mcp-server/t-english-mcp.mjs`)**: Chuẩn JSON-RPC 2.0 over stdio với **10 tools, 4 resources, 3 prompts**, đồng bộ hai chiều không race condition với `/Applications/T-English.app` qua `~/Library/Application Support/T-English/{mcp-state.json, mcp-inbox/}` (được đóng gói sẵn bên trong app bundle).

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

# Chạy toàn bộ 85 unit/integration/native tests
npm test

# Chạy MCP Server qua stdio
npm run mcp

# Đóng gói & nâng cấp trực tiếp /Applications/T-English.app
npm run build:macos
```
