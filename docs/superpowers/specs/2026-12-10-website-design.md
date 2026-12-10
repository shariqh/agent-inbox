# The Agent Inbox website: people and agents

Status: built on 2026-12-10, in the owner's preferred version. Waiting for the owner's yes to go live.

## What it is for

The page said Agent Inbox was an inbox for coding agents. It should say what Agent Inbox is becoming: a place where people and agents work together, on open standards. It speaks to three readers: people who run several agents, people who work with others, and people who build agents.

## What the owner decided

- Keep the layout the site has today: a split headline, a large working demo, a row of numbers, features in two columns, and a short install section. A first version with a new layout was built and turned down.
- Keep it short. No disclaimers, and nothing that says the demo is a demo.
- One line says that some hosted features will be paid. No prices.
- The look stays the same.

## How it is kept that way

`test/dom/marketing.test.ts` holds the page to fewer than 450 words outside the demo, at most 20 words in a paragraph, and no disclaimer wording. The page is still one self-contained file that loads nothing from another site.
