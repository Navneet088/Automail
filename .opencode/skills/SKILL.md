---
name: pro-polish
description: Use when building, editing, reviewing or finishing any project. Covers professional code quality, distinctive UI, fonts, colour palettes, natural human writing, and removing AI boilerplate and AI tool signatures.
---

# Pro Polish

Make every project look and read like a careful developer built it for real users.

## Workflow
1. Read the project first. Follow its existing stack, structure and design system.
2. Before UI work, state the audience, the one main action, the font pair and the palette.
3. Build, then run the app, tests and linter. Never claim something works without running it.
4. Do the cleanup and final checklist below.

## Code
- Small functions, clear names, one responsibility per file.
- Validate input, handle errors, and show useful error messages.
- Keep secrets in `.env`; commit `.env.example` only.
- No dead code, stray `console.log`, unused packages or fake placeholder data in finished work.
- Comments explain why, not what.
- README: what it does, setup, usage, screenshot, licence. Only features that exist.

## UI
- Design mobile first; check 360px, 768px and 1440px widths.
- Spacing scale: 4, 8, 12, 16, 24, 32, 48, 64px.
- Every screen needs loading, empty and error states. Buttons and inputs need hover, focus and disabled states.
- Semantic HTML, labels on inputs, visible keyboard focus, text contrast at least 4.5:1.
- One primary button per screen section. Motion under 250ms; respect `prefers-reduced-motion`.
- Avoid the generic template look: purple-blue gradients, glassmorphism everywhere, emoji as icons,
  three identical feature cards, centred everything, huge rounded corners on every element.
- Use one icon set (Lucide or Phosphor).

## Fonts
Pick one pair that suits the project. Do not default to Inter, Roboto, Poppins or Arial.

| Project type | Headings | Body |
|---|---|---|
| Product, dashboard | Schibsted Grotesk | Source Sans 3 |
| Portfolio, landing | Bricolage Grotesque | Figtree |
| Blog, editorial | Fraunces | Work Sans |
| Developer tool | IBM Plex Sans | IBM Plex Sans (code: IBM Plex Mono) |
| Hindi content | Mukta | Hind |

Load only the weights used (usually 400, 500, 700). Body 16px or more, line height 1.5, line length 60-75 characters.

## Colour
Choose one palette, define it as CSS variables, and never hardcode other hex values in components.
Roughly 60% background, 30% surface and text, 10% accent.

| Palette | Background | Surface | Text | Muted | Accent (white text on it) |
|---|---|---|---|---|---|
| Forest | #F7F8F5 | #FFFFFF | #17211B | #55635A | #1F6F4A |
| Ink and rust | #FAF8F5 | #FFFFFF | #1F1B18 | #645B54 | #A8461F |
| Harbour | #F5F8FA | #FFFFFF | #12202B | #51626F | #0B6478 |
| Night | #111418 | #1A1F26 | #E8ECF1 | #9BA6B2 | #2F6FDB |

In the Night palette use the accent as a button fill, not as small text on the background.

## Writing (humanizer)
Applies to UI text, README, docs, comments and commit messages.
- Plain words, short sentences, active voice. Say the specific thing.
- Cut filler: "delve", "seamless", "robust", "leverage", "elevate", "unlock", "cutting-edge",
  "in today's world", "it's not just X, it's Y".
- No emoji headings, no forced lists of three, no hype, no closing summary that repeats the text.
- Buttons name the action: "Save changes", not "Submit".
- Error messages say what happened and what to do next.
- Keep the author's meaning and voice. Never invent numbers, users, reviews or achievements.

## Remove AI signatures (own project only)
- Search: `grep -rniE "generated (by|with)|co-authored-by|as an ai|chatgpt|claude|copilot|gemini" . --exclude-dir={node_modules,.git,dist,build,.opencode}`
- Read each match. Remove tool credit lines, chatbot leftovers and boilerplate comments.
- Keep real product code that uses these APIs, licence headers, copyright notices and third-party credits.
- Do not add AI credit or co-author lines to new commits.
- Do not rewrite git history unless the user asks and confirms.
- Do not strip watermarks from other people's images, code or media.

## Final checklist
- [ ] Runs without errors; tests and linter pass
- [ ] Works on mobile and desktop, keyboard usable
- [ ] Chosen fonts and palette used consistently
- [ ] Text reads naturally and claims are true
- [ ] No leftover AI signatures, debug code or secrets
- [ ] Report to the user what changed and what was not verified