# AMO listing text (desktop add-on)

Approved by Vaneyen 2026-11-28.
Later (once Tabitis is mature): change "Get the Tabitis release zip from the
person who shared Tabitis with you" to "Get the Tabitis release zip from
[download_address]".

 Paste-ready for the AMO developer hub
(Edit Product Page). AMO's description allows only simple HTML (`<b>`, `<i>`,
`<ul>`, `<li>`, `<a>`, `<code>`) and keeps line breaks; no headings.
Keep it in step with README and docs/12 when features change.

## Name

Tabitis

## Summary (AMO limit 250 characters)

Close tabs without losing them. Tabitis keeps the text of every page you open in a database on your own computer, so you can find any page again from the new tab page. Windows; needs the free Tabitis helper.

## Categories

Tabs; Search Tools

## Description

<b>A cure for open-browser-tabitis.</b>

Do you keep dozens of tabs open "in case I need it later"? Tabitis lets you close them. It quietly keeps the readable text of every page you open, and your new tab page becomes a search box over everything you've seen. Type a few words you remember, press Enter, and the page is back.

<b>What you get</b>
<ul>
<li><b>Close tabs without worry.</b> Every page is kept the moment it loads. Close a tab, a window, or the whole browser: the page is one search away.</li>
<li><b>Search by what you remember.</b> Search the full text of pages, not just titles. Filters such as <code>site:</code>, <code>after:</code>, <code>before:</code>, <code>has:note</code> and "exact phrase" narrow it down. If the page is still open, Tabitis switches to that tab instead of opening it again.</li>
<li><b>Close &amp; keep.</b> The toolbar button (or Alt+Shift+K) closes the current tab or the whole window, with an optional note you can search later.</li>
<li><b>Recent and frequent pages</b> on the new tab page, so the things you use most are one click away.</li>
<li><b>Guides.</b> Turn a page of links (a documentation index, a reading list, your bookmarks) into a guide: every link is kept and searchable, you can add notes and stars, dead links are flagged, and the guide exports to Markdown.</li>
<li><b>Bookmark cleanup.</b> Import your bookmark folders as guides and see which bookmarks are dead, moved or still alive. Nothing is removed until you press a button, and a backup of your bookmarks is downloaded first.</li>
<li><b>Works across your browsers.</b> Firefox, Chrome, Edge and Brave on the same computer share one database, so you can search a page you opened in another browser.</li>
</ul>

<b>Private by design</b>
<ul>
<li>Everything stays on your computer, in a database in your own Windows profile. Nothing is sent anywhere: no account, no cloud, no sync, no analytics.</li>
<li>Private windows are never recorded.</li>
<li>A built-in check looks for personal details (Canadian health card numbers and SINs, dates of birth, medical record numbers, clinical notes) <i>inside the page, before anything is saved</i>. If a page looks like it has them, Tabitis keeps only the page's address (without the parts that could hold personal details) and asks you to review it.</li>
<li>Pause recording for an hour, tell Tabitis never to record a site, or forget a page completely, whenever you like.</li>
</ul>

<b>How it works</b>
Firefox add-ons can't keep a searchable database shared with your other browsers, so Tabitis has two parts:
<ul>
<li>this add-on, which reads the text of the pages you open and shows the search page, and</li>
<li>the <b>Tabitis helper</b>, a small program on your computer that stores the pages and searches them. It runs only while your browser is talking to it, never connects to the internet, and installs for your Windows user only (no administrator rights needed).</li>
</ul>
Without the helper the add-on can't save or search anything; pages it sees are queued for up to 7 days and saved once the helper is installed.

<b>Getting started</b>
<ul>
<li>Get the Tabitis release zip from the person who shared Tabitis with you, unzip it, and run <code>Install.cmd</code>. That installs the helper.</li>
<li>Install this add-on and open a new tab. If Firefox asks whether to keep the new tab page, choose <b>Keep</b>. The Status panel should say <b>Recording</b>.</li>
<li>On first run Tabitis imports your bookmarks and history and keeps the tabs you already have open. Progress shows in the Status panel.</li>
</ul>

<b>Why Firefox asks for these permissions</b>
<ul>
<li><b>Access your data for all websites:</b> to read the text of the pages you open. That text goes only to the helper on your computer.</li>
<li><b>Exchange messages with programs other than Firefox:</b> to talk to the Tabitis helper.</li>
<li><b>Read and modify bookmarks:</b> to import bookmarks, and to remove or update one only when you press a button in Bookmark cleanup.</li>
<li><b>Access browsing history:</b> to import your history on first run, and for a daily check that no page was missed.</li>
<li><b>Access browser tabs:</b> to switch to a page that's already open, and for Close &amp; keep.</li>
<li><b>Override the new tab page:</b> the new tab page is where you search.</li>
</ul>

<b>Good to know</b>
<ul>
<li>Windows only for now. The add-on is for Firefox on desktop; Firefox for Android isn't supported yet.</li>
<li>Each computer has its own database. Pages from one computer can't be searched from another.</li>
<li>Tabitis is a personal project shared with friends, at an early stage (version 0.2). Feedback is welcome.</li>
</ul>
