# RupeeTrace Creative Direction & Concept Evaluation

> **Historical record:** Documents early design concepts; live theme tokens (`#182a27` / `#f5f6f3` / `#126b65`, `IBM Plex Sans Variable` + `JetBrains Mono Variable`, no glass blur) are defined in `apps/web/src/styles/tokens.css`.

Prior to modifying application code, three genuinely distinct interactive HTML/CSS prototypes were designed, rendered in headless Edge (`1360×820`), and visually audited side-by-side.

## 1. Candidate Concepts Explored

| Concept | Prototype | Aesthetic & Spatial Model | Strengths | Weaknesses |
| --- | --- | --- | --- | --- |
| **A. Financial Investigation Studio** | [concept-a-studio.html](concepts/concept-a-studio.html) · [PNG](concepts/concept-a-studio.png) | Dark obsidian 3-column canvas (Queue · Causal Graph · Source Inspector) | Exceptional causal flow diagram (`Invoice -> Payment -> Posting`) and backlit OCR inspection | Steep learning curve for casual business owners; overly rigid 3-column minimum width on laptops/tablets |
| **B. Editorial Archival Folio** | [concept-b-editorial.html](concepts/concept-b-editorial.html) · [PNG](concepts/concept-b-editorial.png) | Warm archival vellum (`#f6f4ef`), deep ink (`#171614`), forest verdigris (`#0e5a4a`), open hairline dividers, daily brief headline | Unmistakable visual identity (zero SaaS gray card soup), calm hierarchy, beginner-friendly plain English, crisp adaptability | Needs persistent navigation access & dense expert ledger sheet transitions |
| **C. Unified Money Flow & Drawer** | [concept-c-flow.html](concepts/concept-c-flow.html) · [PNG](concepts/concept-c-flow.png) | Left rail + 3-stage Cash Clearing Pipeline + persistent right investigation drawer | Keeps users grounded in `Billed -> Collected -> Bank Cleared` without switching tabs to trace an event | Always-open third drawer compresses tabular ledger screens on `1280px` viewports |

## 2. Selected Creative Synthesis: **Archival Folio & Connected Flow**

- **Visual Language (Concept B)**: Replaces clinical cool-slate SaaS gray and repetitive boxed metric cards with **Warm Archival Vellum** (`#F6F4EF` light) and **Warm Carbon Folio** (`#111110` dark), forest verdigris (`#0E5A4A` / `#2DD4BF`), burnished amber (`#B45309`), carmine seal (`#B42318`), open editorial hairline bands, and crisp `Inter Variable` + `JetBrains Mono Variable` hierarchy.
- **Spatial & Navigation Model (Concept C Hybrid)**: Retains the collapsible rail (`224px <-> 60px`) for all 11 workspaces (preserving Playwright regression accessibility hooks) while turning **Overview** into an interactive **Morning Brief + Cash Clearing Pipeline (`Billed -> Collected -> Bank Cleared`)** with a **Contextual Slide-Over Evidence Drawer** triggered cleanly on demand rather than permanently stealing viewport width.
- **Signature Reconciliation & Studio Experiences (Concept A)**: Replaces dense raw strings (`100000p`) inside **Reconciliation Workbench** with a **Visual Relationship Node Chain** (`Source Record -> Rule & Delta -> Posting Impact`), plain-English financial explanations, and progressive disclosure of DR/CR journal tables.
