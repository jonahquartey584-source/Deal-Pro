# WhatsApp auto-replier

Runs on your MacBook and links to WhatsApp (personal or **WhatsApp Business**) the way WhatsApp Web does. Your phone keeps working normally.

Each number runs as its own **profile**, with its own login, settings and learned style. You can run both at once in two Terminal windows:

| Number | Start it with | Settings file |
| --- | --- | --- |
| Business number (WhatsApp Business app) | `npm run start:awake -- business` | `config.business.json` |
| Personal number | `npm run start:awake` | `config.json` |

## What it does

**On every number**

- **Learns how you text.** It reads your recent chats (up to 60 chats, the last 300 messages in each) and writes in your style: length, capitals, slang, emoji. It also learns how you talk to each person. It keeps learning from every message you send yourself.
- **Replies automatically, as you.**
- **Says "hold on" when it needs you.** That covers deals, prices or terms, documents, meetings, complaints, or anything it would have to guess. It sends "hold on" to the person and posts the message in **Qp Homebase**.
- **Sends a picture of the chat** with every alert in Qp Homebase, so you see the conversation at a glance.
- **Lets you answer from Qp Homebase.** Swipe-reply to the alert and type; the bot sends your answer to the person as you.
- **Leaves out anyone you choose** (tell it "stop replying to Mum").
- **Pauses while you're texting.** When you send a message in a chat yourself, the bot holds off there. About 3 minutes after your last message, if they've replied, it carries on the conversation. If you start typing while it's typing, it doesn't send. (WhatsApp doesn't tell linked devices when you're typing on your phone, so it goes by the moment you send.)
- **Types like a person.** It reads first, then shows "typing…" for as long as a quick phone typist would take, and uses emojis sparingly (never the same one again and again).
- **Manages every chat except those labelled Skip.** Unread, marked unread, archived, or just not answered yet: it checks every few minutes and replies. When someone wants to go ahead with a deal you get an alert, but the bot keeps looking after the chat (without agreeing terms) until you step in. When someone wants a call, they get an answer straight away and you confirm the time. If something fails, it tries again instead of dropping the message.
- **Never goes quiet on someone.** Reply limits and quiet hours make it wait and try again later instead of dropping the chat. A "hold on" waits for you for 2 hours (`holdExpiresHours`), then it carries on. When you resume the bot or let someone back in, it goes back and answers anything it missed.
- **Never loses a client.** Its files are saved safely (a crash or update mid-save can't wipe them, and a backup is kept). If a client ever goes missing, they're rebuilt from the deal search history, and if WhatsApp changes someone's chat ID they stay in the pipeline.

**LinkedIn too (switch it on from the dashboard)**

- The bot checks your LinkedIn messages every couple of minutes and answers them like WhatsApp, in your style, through the same pipeline (criteria → Claude search → deal pack attached → feedback).
- Property conversations are answered automatically; anything else comes to Qp Homebase as a draft (`"linkedin": { "replyToEveryone": true }` answers everyone).
- First time: press **Switch on** on the LinkedIn card and sign in in the window that opens. After that it runs in the background.
- It only answers people who message you, types at a human pace and sends at most 15 messages an hour. LinkedIn doesn't allow automation, so there is still some risk to the account.
- The dashboard's **All / WhatsApp / LinkedIn** switch (top right) filters the approvals, alerts, pipeline, clients, Claude searches and activity.

**Rentals as well as deals.** Someone asking for rooms or flats to rent (for themselves or their clients) is helped like any client: the bot gets the area, monthly budget, what they need and move-in date, then Claude searches SpareRoom, OpenRent, Rightmove and Zoopla rentals and sends them a pack.

**Extra on the business profile: the deal sourcing pipeline**

This is how the bot handles steps 2–8 of your business system:

1. **Everyone gets a reply automatically** (set `"autoForEveryone": false` in `approval` to go back to approving saved contacts). Calls, joint ventures, Qp Digital, holds, deal packs for saved contacts and messages over 3 days old still come to you first.
   - **Previously: instant replies for new investors only.** If a **new number** (someone not saved in your contacts) messages about deals, the bot answers within seconds and handles the whole conversation by itself.
   - **Every other message goes to Qp Homebase first.** That covers saved contacts and anything that isn't deal sourcing. The bot drafts a reply and posts it with a picture of the chat (✋ *Approve reply to …*), and nothing is sent until you approve.
   - **To approve:** swipe-reply ✅ to the draft (or `!send N`) to send it as written.
   - **To change it:** swipe-reply with your own words to send those instead.
   - **To skip:** `!skip N` sends nothing.
2. **Collects their criteria.** It talks as you, a deal sourcer looking for investors. It asks about strategy (BTL, HMO, SA, R2R, flips…), areas, budget, cash or mortgage, and timeline, and mentions **Deal Pro (usedealpro.com)** once.
3. **Searches with Claude.** Once it has strategy, areas and budget, **Claude** searches live UK listings. This runs through Claude Code on your Mac, using your Claude subscription. Claude opens each listing to check it's still available and works out the key figures.
4. **Sends a deal pack.** The client gets a short message in your style plus a **PDF deal pack**. Their copy has no listing links or addresses (pre-NDA). Your copy, with links, goes to the Qp Homebase group.
5. **Loops until they're happy.** It asks what they think. If they want something different or ask for more, it searches again and sends a new pack, without repeating deals they've already seen.
6. **Hands over when they're ready.** When they want to go ahead, it steps back from that chat and alerts you: "🎯 *Name* wants to move forward with …". From there it's yours.

Other things it does on the business number:

- **Leaves joint ventures to you.** No reply; you get "🔔 you have to respond to *Name* about …" with a picture of the chat.
- **Leaves Qp Digital to you, with a suggested reply.** Same alert, plus "💬 You could say: …".
- **Reminds you** every 3 hours until you've answered anything it flagged.

**Deal packs: one HTML file in the Deal Pro evidence-pack style**

Clients get their deal pack as **one HTML file** in the WhatsApp chat. They tap it and it opens in their phone's browser.

- **The overview:** a dark Deal Pro page with one card per deal. Each card has photos, a verdict pill and score, area, price, strategy and the headline number.
- **The full pack:** **View deal pack** on any card opens the white pack:
  - the verdict and score box
  - property facts and floor area
  - a key-numbers grid
  - sold comparables
  - refurbishment breakdown
  - numbers after all costs
  - why it fits, and what to check
  - *Made with Deal Pro*
- **Footer:** the file ends with the due-diligence and no-viewings notes and **"Found by Deal Pro · usedealpro.com"**.
- **Pre-NDA:** the client's file has no street address or house number, no listing or evidence links, no agent, auction house or website names, and comparables described by type, size and distance.
- **Your copy:** a PDF with everything, including addresses and evidence links, goes to Qp Homebase.

Claude's search collects the evidence for each deal: EPC floor area, 2–4 sold comparables, auction results where relevant, a refurbishment breakdown and the numbers after all costs. That takes longer, so packs have 4 deals by default (`dealsPerPack`). Set `"sourcingFee": "2% of the purchase price"` in the `broker` settings to include your fee in the numbers.

**Every client's criteria go to Claude**

As soon as any client (new number or saved contact) has given a strategy, areas and budget, the search goes to Claude.

- **New deal-sourcing numbers** get their deal pack (the HTML file) straight away.
- **Saved contacts:** their pack waits for your approval (📦 *Deal pack ready for…*).

**Deal Pro prospects**

Label a chat **Deal Pro prospect** in WhatsApp Business. The bot then helps that person and works on getting them using Deal Pro, which finds any deal, anywhere, for any strategy. It explains what Deal Pro does using only what's on usedealpro.com, relates it to what they're trying to do, suggests trying it free, offers a walkthrough call, and follows up without being pushy.

- **Statuses:** Interested / Trying it / Signed up 🎉 / Not interested, shown on the dashboard's **Clients** tab.
- **Alerts:** you get told when someone's trying it or has signed up.
- **Replying:** set `"prospects": { "auto": false }` if you'd rather approve every reply to prospects.

**Chats labelled "Skip" are ignored**

In WhatsApp Business, label a chat **Skip** (open the chat → ⋮ / contact name → *Label chat*). The bot then leaves it alone completely: no reply and no draft, even when the chat is unread. Remove the label and the bot handles that chat again. To use other label names too, set `"skipLabels"` in `config.business.json`.

**Call bookings: you confirm, then they go in your CRM**

When someone wants a call, the bot **never confirms it itself**. You get **📞 [Name] wants a call: Sat 29 Nov, 14:00**, with a draft reply such as "Saturday at 2pm works, speak then".

- **To confirm:** swipe-reply **✅** in Qp Homebase, or on the dashboard check the date and time and press **Confirm Call**. The reply is sent and the call becomes a **follow-up in your Qp Homebase CRM** on that day, so it shows on My day, with a "call booked" activity on their contact.
- **To suggest another time:** send your own reply instead. The call is only booked once a time is confirmed.
- **If they didn't give a time:** the draft asks what day and time suit them.

**What the bot always knows about your business**

These facts are built in on the business number:

- **Any deal, anywhere:** you source every kind of deal (BTL, HMO, SA / R2R, BRRR, flips, auctions / BMV, commercial, development) **in any UK location**.
- **London is your strongest area.** You're based there. When a client is open on location, Claude's deal search starts with London.
- **No viewings.** You don't do property viewings. The bot says so clearly; it doesn't hold the message.
- **Due diligence:** clients must **do their own due diligence** on top of what you provide. The bot says so when someone's moving forward, and every deal pack says it at the bottom.

To change them, edit `"businessFacts"` in `config.business.json`.

**A problem solver**

When a client brings a problem or question, the bot tries to actually solve it, like an experienced UK property professional would: finance and bridging, refurb costs, HMO licensing and Article 4, planning, leases, stamp duty, the numbers, legal steps and strategy. It answers in your texting style, keeps it short, and never makes up facts. Anything that commits you still waits for you.

**Your investor network, remembered and matched**

- **It remembers your network.** From every conversation, the bot builds a memory of your **investors** (what they invest in, where, how much, cash or mortgage, open to JVs) and of people **looking for investment** (what they need, how much, the area, what they're offering). Deal-sourcing clients count as investors too.
- **You can add to it:**
  - **Scan my chats** on the dashboard's **Network & matches** tab reads your recent chats to find the investors you already have.
  - **+ Add person** adds someone by hand.
- **It finds matches.** When someone needs an investor, the bot checks your investors and finds the best fits.
- **You approve the approach.** For each good fit, it drafts a message to the investor describing the opportunity **without naming anyone**. The draft waits in ✋ *Waiting for your approval*.
- **It tells you when to introduce them.** If the investor says they're interested, you get 🤝 *"[Investor] is interested — introduce them"*, plus a to-do. You make the introduction; names and numbers are never shared without you.
- **Each pair is only suggested once.** You can *Dismiss* a match, *Mark introduced*, or *Find other investors*.

**Conversations never go quiet halfway**

Once the bot has answered someone itself, it keeps answering that conversation automatically. It doesn't flip to "needs approval" just because the next message is a slightly different topic. Anything property-related counts: deals, rentals, landlords, R2R and so on. People looking for a rental get pointed to Deal Pro, which searches rentals and landlord-direct lets, instead of just "sorry". The hourly limit counts whole answers, not each message bubble.

**Missed, unread and archived messages are answered too**

The bot remembers when it was last running. When it starts, it goes through every chat that had a message while it was off or updating, **even ones you've already read on your phone**, plus every unread chat, including archived ones. It repeats this check every 5 minutes. Anything not yet answered is dealt with:

- **New deal-sourcing numbers** get a reply automatically.
- **Everyone else** becomes a draft for you to approve.
- **Anything older than 3 days** only ever becomes a draft, never an automatic reply.
- **The dashboard log** marks archived chats as (archived).

**No duplicate messages**

- **One copy only:** only one copy of the bot can run per number. A second copy refuses to start.
- **One answer per message:** each incoming message is answered or drafted once, even across restarts.
- **No repeats:** the bot never sends the same text to the same person twice within 6 hours.

**Connected to the "Deal sourcing" dashboard in Qp Homebase's CRM** (the planner app on this Mac)

Qp Homebase only lets other programs update its **CRM**; to-dos, tasks, plans and the timetable are its own. So the bot keeps to the CRM:

- **Contacts:** every investor is a contact under the **Deal sourcing** dashboard (found by name, any capitals).
- **Stages:** these only move forward: lead → contacted (pack sent) → proposal (wants to go ahead). Won and lost stay as you set them.
- **Follow-ups:** each step sets a follow-up date, so who's due or overdue shows on that dashboard and on **My day**.
- **Booked calls:** these become a CRM follow-up on that day, with a "call booked" activity.
- **Activity:** every step is logged on the contact.
- **To-dos and plan steps:** the bot doesn't add any. Those reminders still arrive in your Qp Homebase WhatsApp group.
- **If the planner isn't running:** the bot carries on, and the dashboard shows the exact reason it can't reach it.

You can change the business details, the topics it leaves to you, and the reply delay in `config.business.json`.

> ⚠️ WhatsApp doesn't officially allow automation on accounts that use the app, so there's a small risk to the number. Delays and reply limits keep it low.

## Before you start

1. **Create the homebase chat.** In WhatsApp, create a group called **Qp Homebase**. If you're running both numbers, put both numbers in it. The bot finds it by name.
2. **Install Node.js 20 or newer** from https://nodejs.org (the LTS download).
3. **Have your OpenAI API key ready.** You can use the same key as Deal Pro. You'll find it at https://platform.openai.com/api-keys. OpenAI writes the chat replies.
4. **Install Claude Code and sign in.** Claude does the deal searches using your Claude subscription. In Terminal, install it:

   ```bash
   npm install -g @anthropic-ai/claude-code
   ```

   Then run `claude` once, sign in with your Claude account, and type `/exit` to leave.

## Install (one time)

In **Terminal**:

```bash
curl -L -o /tmp/wa.zip https://codeload.github.com/jonahquartey584-source/Deal-Pro/zip/refs/heads/claude/keen-cerf-1ok1pd && unzip -q -o /tmp/wa.zip -d /tmp/wa-unzip && cp -R /tmp/wa-unzip/Deal-Pro-claude-keen-cerf-1ok1pd/whatsapp-bot ~/whatsapp-bot && echo "Downloaded to ~/whatsapp-bot"
```

This downloads the project (about 65 MB, because the site's videos come with it) and keeps only the bot.

```bash
cd ~/whatsapp-bot && npm install
```

```bash
sed -i '' '/OPENAI_API_KEY/d' ~/.zshrc; echo 'export OPENAI_API_KEY="paste-your-key-here"' >> ~/.zshrc && source ~/.zshrc
```

Paste the **whole line**, with your key between the quotes. Never paste the key on its own.

Then download the browser the bot uses (needed on newer versions of npm, which skip this during install):

```bash
npx puppeteer browsers install chrome
```

If you installed an earlier version, move the old `whatsapp-bot` folder (in your home folder) to the Bin first, then run these again. Your old settings won't carry over.

## Updating

The version you're on shows at the top of the dashboard (e.g. **v2.0.0**). It turns orange with a banner when a newer version is out. You can also check in Terminal:

```bash
cd ~/whatsapp-bot && npm run version
```

To update to the latest version, run this in a second Terminal tab (**Cmd + T**):

```bash
cd ~/whatsapp-bot && npm run update
```

It downloads every file of the latest version and keeps your settings, style, clients, network and WhatsApp login. Afterwards, restart the bot: **Ctrl + C** in its window, then `npm run show -- business`.


**Updating no longer logs WhatsApp in again.** WhatsApp runs in its own separate program that the bot starts the first time and that keeps running in the background. When you stop the bot (Ctrl + C) to update or restart, WhatsApp stays connected and logged in, so the bot reconnects to it in seconds. Messages that arrive meanwhile are answered when the bot is back.

- To stop WhatsApp completely (for example before shutting the Mac down for a long time): `npm run stop-whatsapp -- business`. It stays linked and reconnects next time you start the bot.
- The WhatsApp window (with `npm run show`) belongs to that separate program: minimise it, don't close it. If it's closed it reopens by itself.
- Its log is in `wa-host.business.log` in the bot folder.
- To go back to the old way (WhatsApp inside the bot), set `"whatsapp": { "separateConnection": false }`.

## Dashboard (monitor everything)

When the bot starts, your browser opens its dashboard. Business number: **http://localhost:4322**. Personal number: **http://localhost:4323**.

It only works on this Mac, and only while the bot is running. It has five tabs:

- **Overview**
  - Status of WhatsApp, the Qp Homebase group, Claude Code, OpenAI and the Qp Homebase planner.
  - The WhatsApp QR code when the bot needs linking.
  - Counts for each stage of the pipeline.
  - **Approvals:** approve, edit or skip drafts.
  - **Needs you:** reply to the people the bot flagged.
  - A live feed of everything the bot does.
- **Clients & pipeline**
  - Every investor on a board by stage: getting criteria → searching → pack sent → no deals → wants to proceed.
  - Open a client to edit their criteria, see the conversation and open their deal packs, both your copy and theirs.
  - **Run a Claude search** for a client by hand.
  - **+ Log a client:** add someone who reached you another way, such as a call or Facebook.
- **Claude searches:** every search, with its status, how long it took, the deals it found, and any errors.
- **Activity log:** the full history, which you can filter.
- **Diagnostics:** one button checks WhatsApp, the browser, OpenAI, Claude Code, the planner and your settings. Anything that fails comes with the fix, and a button where one exists: *Restart WhatsApp*, *Clear stuck searches*, *Relearn style* or *Set name*.

The **Pause bot** button at the top stops all automatic replies until you resume.

## Facebook group posts (dashboard tab)

1. **Add your groups.** For each Facebook group you post in, press **+ Add group** and enter:
   - its link
   - its **type**: HMO investors, buy-to-let, serviced accommodation / R2R, BRRR / refurb, sourcing, beginners, auctions / BMV, commercial, local / regional, marketplace or general
   - the area, for local groups
   - its **rules about promotion**
   - how often you can post there
2. **Write a post.** Press **✍️ Write post**. The bot writes a fresh post in your voice saying you have leads to great property deals of every strategy and location, adapted to that group's type and rules, with your number on the last line. The wording is different every time, because identical posts get flagged as spam.
3. **Post it.** Press **📋 Copy & open group**, paste it into the group, press Post, then **✅ Mark as posted**.

**To do every due group in one sitting:**

1. Set **Groups this session** (for example 5) and press **✍️ Write posts**. This writes a tailored post for that many due groups.
2. Press **▶️ Start posting run**. It steps through the groups one by one: **Copy & open group** → paste → Post → **Posted — next**.

Groups that are due a post show **Due now**, and the tab shows a count. **Find more property groups to join** has ready-made Facebook searches. Set the line at the bottom of every post (your WhatsApp number) at the top of the tab.

Facebook doesn't allow automated posting in groups, and accounts that do it get blocked. So the bot writes the posts and you press Post. Each group takes a few seconds.

## Test it first (practice chat)

```bash
cd ~/whatsapp-bot && npm run try -- business
```

You play an investor messaging you, and it shows exactly what the bot would do:

- its replies
- holds and 🔔 alerts
- the 📋 criteria it picked up

Once you've given a strategy, areas and budget, it runs the **real Claude deal search** and opens the PDF deal pack in Preview.

Nothing is sent on WhatsApp. Type `/new` to start again and `/quit` to stop.

## Link the business number

```bash
cd ~/whatsapp-bot && npm run start:awake -- business
```

A QR code appears in Terminal, and a large copy opens in Preview. On the phone with the **business** number:

**WhatsApp Business → ⋮ (Android) or Settings (iPhone) → Linked devices → Link a device**, then scan the code.

- **Scan straight away.** Each code works for about 20 seconds, then a new one replaces it.
- **The bot stops after 5 unscanned codes.** That's on purpose: too many attempts make WhatsApp block linking for a while. Start it again when you're ready.

### See the bot's WhatsApp in a window

```bash
npm run show -- business
```

This opens a Chrome window with WhatsApp Web in it. Scan the QR code shown there, then watch the bot read and reply. Leave the window open (you can minimise it); closing it stops the bot. Avoid clicking around in it: opening a chat there marks it as read.

### Rather type a code than scan?

Put the business number in `config.business.json`, for example `"linkWithPhoneNumber": "+44 7700 900123"`, and start the bot. It shows an 8-character code.

On the phone: **Linked devices → Link a device → "Link with phone number instead"**, then type the code.

### "Can't link new devices at this time"

That message comes from WhatsApp, not the bot. Usually it means there were too many link attempts in a short time. To fix it:

1. **Wait.** Usually an hour or two; occasionally up to 24 hours. Don't keep retrying in the meantime, because each try resets the wait.
2. **Remove old links.** On the phone, open **Linked devices** and remove any old or unused entries. You can have at most 4.
3. **Update WhatsApp Business** from the App Store or Play Store.
4. **Clear the old login and start again:**

```bash
npm run reset -- business
```

```bash
npm run start:awake -- business
```

This version also fixes two problems on the bot's side:

- It uses the library's fix for WhatsApp's new login page (released 24 Nov).
- It identifies itself as a current version of Chrome. The library's default was Chrome 101, which WhatsApp can reject.

## After linking

1. The bot reads your chats to learn your style. This takes a few minutes, and Qp Homebase gets a message when it's done.
2. Open `config.business.json` and change `ownerName` to your name.
3. Leave the Terminal window open; closing it stops the bot. `start:awake` keeps the Mac awake.

## Official WhatsApp (recommended: stops the logouts)

By default the bot drives WhatsApp Web in a Chrome window. WhatsApp doesn't allow that, and it can log the bot **and your phone** out, or ban the number. The official **WhatsApp Business Platform** is allowed to send automated replies, so that can't happen. You keep your number and keep using the WhatsApp Business app on your phone ("coexistence"); the bot answers through the official connection and still pauses when you reply from your phone.

What changes:
- **Alerts and drafts come to your personal WhatsApp** (official WhatsApp can't post in groups like Qp Homebase). Reply there exactly as you did in Qp Homebase: ✅, your own words, or plain English. WhatsApp only lets a business message you freely for 24 hours after you last messaged it, so send the business number any message once a day (the bot keeps alerts until you do).
- **Replies to customers must be within 24 hours of their last message** (WhatsApp's rule). Older chats are flagged for you to answer from your phone.
- **Deal packs go as a PDF** (official WhatsApp can't send HTML files). Same pre-NDA pack, photos included.
- **"Skip" labels aren't visible to the API.** Tell the bot "skip +44…" (or "ignore Name") in your personal chat with it instead.
- The bot only sees messages from the moment it's connected (no old history).

### Set it up (once, about 30 minutes)

1. **The mailbox** (a tiny standalone website that receives your messages 24/7, separate from any other site). It's in the `mailbox` folder. Deploy it as its own free Netlify site, then in that site's **Environment variables** add:
   - `BOT_KEY`: a long random password (at least 24 characters)
   - `WEBHOOK_KEY`: another long random word
2. **Connect your number with 360dialog** (an official Meta partner that offers "coexistence", so the number stays on your WhatsApp Business app). Sign up at 360dialog, choose to connect an existing **WhatsApp Business app** number, and follow the steps on your phone. Then create an **API key** in their hub.
3. **Point 360dialog at the mailbox.** Set the webhook address to: `https://YOUR-MAILBOX.netlify.app/wa?key=YOUR_WEBHOOK_KEY`
4. **Keys on your Mac** (paste each, then your key, then Enter):
   ```bash
   read "K?360dialog API key: "; sed -i '' '/D360_API_KEY/d' ~/.zshrc; echo "export D360_API_KEY=\"$K\"" >> ~/.zshrc
   ```
   ```bash
   read "K?Mailbox BOT_KEY: "; sed -i '' '/MAILBOX_KEY/d' ~/.zshrc; echo "export MAILBOX_KEY=\"$K\"" >> ~/.zshrc; source ~/.zshrc
   ```
5. **Settings**: in `config.business.json` set `"whatsapp": { "mode": "cloud" }` and fill in `"cloud"`: your `businessNumber`, your personal `ownerNumber` and the `mailboxUrl`.
6. **Remove the old link**: on your phone, WhatsApp Business → Linked devices → remove the bot's old "Chrome" device.
7. Start the bot (`npm run show -- business`), then send "hi" to your business number from your personal WhatsApp. The bot answers you there. Run Diagnostics should show WhatsApp connected through the official platform.

(Direct with Meta instead of 360dialog: set `"provider": "meta"` and `phoneNumberId`, put your permanent token in `WHATSAPP_TOKEN`, and on the mailbox site set `VERIFY_TOKEN` and `APP_SECRET` and use `https://YOUR-MAILBOX.netlify.app/wa` as the webhook. Meta's own sign-up doesn't keep the number on the WhatsApp app.)

## The AI (OpenAI first, your Claude subscription as backup)

Replies and the bot's understanding of what you tell it use your **OpenAI key** first, with gpt-5-mini (good and cheap; set `"ai": { "model": "gpt-5.5" }` for the best quality at a much higher cost). The moment OpenAI can't answer, for example **your credit runs out** or the key is rejected, that reply goes **straight to your Claude subscription** (Claude Code on this Mac), so nobody waits. While OpenAI is out of credit the bot skips it and uses Claude for 30 minutes, then tries OpenAI again in case you've topped up.

Deal searches always use your Claude subscription (Sonnet). The dashboard's **AI** card shows which one is answering and how many replies each has written; Run Diagnostics checks both.

To use Claude first and OpenAI as the backup instead, set `"ai": { "provider": "claude" }`.

## Memory and learning

The bot adapts as you use it (kept on this Mac in `memory.business.json`):
- **It learns from your corrections.** When you change a draft before sending (or send your own words instead), it saves what it wrote next to what you sent, and writes like your version from then on.
- **It remembers what you tell it.** "remember Raul is a cash buyer", "always mention Deal Pro to letting agents". Say "forget …" to drop one.
- **It keeps short notes on each client**, refreshed every few messages, and keeps learning your texting style from every message you send yourself.

Replies are short and human (usually one message, one question at a time), and it only answers chats about deal sourcing, property or Deal Pro: anything else, and anyone labelled **Skip**, is left for you.

## Talking to the bot (in Qp Homebase, or "Ask the bot" on the dashboard)

Just text it in plain English, or attach photos in the dashboard chat (📎, paste or drag). It remembers the conversation and reads the chat of anyone you mention. For example:

- "run messages" (or the **Run Messages** button at the top of the dashboard): goes through every chat from the last 7 days (unread, marked unread, archived, or simply not answered) and replies wherever it should, then shows what it found

- "pause" / "back on"
- "reply to everyone you missed"
- "send Elena's draft" (or swipe-reply ✅ on the draft)
- "make that shorter" (swipe-reply on a draft)
- "tell +44 7700 900123 I'll call at 6"
- "stop replying to Mum" / "you can reply to +44 7763 349435 again"
- "who's waiting on me?" / "how's the pipeline looking?"
- "run a new search for Daniel"
- "send this to Mei" (with a photo attached) · "send Mei more photos of deal 2"
- "send Raul the full details" (after the NDA) · "remember Raul is a cash buyer"

Swipe-replying to an alert with your own words still sends those words to the person.

The old commands still work (several in one message too, e.g. `!resume and !include +44…`):

| Command | What it does |
| --- | --- |
| *swipe-reply to an alert* | Send your answer to that person |
| `!reply 4 your text` | Same, using the alert number |
| *swipe-reply ✅ to a draft* / `!send 4` | Approve a draft and send it as written |
| `!skip 4` | Send nothing for that alert |
| `!done 4` | You've dealt with it; the bot can carry on in that chat |
| `!exclude Name` / `!include Name` | Stop / restart auto-replies for someone (a saved name or a number) |
| `!excluded` | List excluded and blocked people |
| `!block +44…` | Ignore someone completely |
| `!pause` / `!resume` | Stop / restart all auto-replies |
| `!status` | Current settings |
| `!learn` | Relearn your style |
| `!style` | Show what it learned about how you text |
| `!digest` | AI summary of messages since the last digest |
| `!run` / `!catchup` | Run messages: answer anything that was missed |

If both numbers are linked, each bot only listens to its own number. Answer business alerts from the **WhatsApp Business** app, and personal alerts from normal WhatsApp.

## Files that stay on your Mac

Nothing here is uploaded to GitHub. Chat text only leaves the Mac when it's sent to OpenAI to learn your style or write a reply.

- Settings: `config*.json`
- Learned style: `style*.json`
- Investor criteria: `leads*.json`
- Queued replies: `schedule*.json`
- WhatsApp login: `.wwebjs_auth/`
