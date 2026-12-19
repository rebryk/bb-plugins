# Superhuman

Superhuman-style speed for BB:

- **Shortcuts.** Shortcut hints on a held modifier; **/** searches, **H**
  snoozes, **E** archives, and numbers open a new thread's menus, in any
  keyboard layout.
- **Universal Search.** Find commands, threads, and snoozed threads using both
  the typed query and its English/Russian keyboard equivalent.
- **Snooze.** Tap the moon in a thread's header to hide the thread until
  tomorrow at 9:00, with Undo, or hold or right-click it to pick a time or
  **Someday** with no time; it comes back sooner when its agent needs you.
  **Show snoozed threads** lists them.
- **Archive Button.** Archive a thread from its header, next to Snooze.
- **Search Actions.** Thread search lists archived threads too, and **⌘↵**
  unsnoozes a snoozed thread or unarchives an archived one instead of opening
  it in split.
- **Dismiss Cards.** A close button on the cards above a thread's message box
  for background work, child threads, and the pull request; a card stays
  hidden in its thread until its words change.
- **Mobile Layout.** Bottom bars, edge swipes, and haptics on phones, with a
  fixed interface scale and pinch-to-zoom images. Thread titles stay hidden.
  On a near-square screen, such as a foldable's, one glass column of buttons
  at the right, with a microphone: tap to talk, hold to switch to typing.
- **Hide Title Bar.** In the macOS desktop app, no top row with back, forward,
  and the sidebar button; their shortcuts still work.
- **UI Polish.** Icons in one tone and a thread bar without the external editor
  picker, with fixes for Safari's layout, for a Tesla's keyboard, and for inline
  visualizations in BB's iOS app.
- **Brief Replies.** Agents answer in few plain words, in the language you
  write in, after Andrej Karpathy's advice, in threads started once it is on.

Settings have a switch for each, all on by default except Hide Title Bar and
Brief Replies.
Turning Snooze off brings snoozed threads back.

## Install

Needs bb 0.47.0 or later. Install the plugin on every server you open, since a
BB page loads only its own server's plugins.

Shortcuts work on desktop, outside text fields, by key position, so **H** is
**H** in a Russian layout too; BB's own modified shortcuts accept the key
position as well when the typed character has no binding. While a modifier's
hints show, BB's own hints stay hidden. Snooze sits before Archive in every
thread menu. To snooze from a sidebar row in one click, add it in the row
menu's **Customize row actions**. A tap on the filled moon of a snoozed thread
wakes it.

A thread snoozed until **Someday** stays hidden until its agent finishes a turn
or needs an answer, or until you unsnooze it. Type "forever" to find it in the
picker. A snoozed thread keeps its workspace, so it suits a thread you may
return to: five minutes after the last live thread in a worktree is archived,
BB removes the worktree with any uncommitted changes.

On a phone, Mobile Layout moves BB's bars into capsules at the bottom of the
screen and the sidebar's navigation to its bottom, opens the sidebar and
the right panel with swipes from the screen's edges, and hides the bars while
the keyboard is open, leaving a terminal's row of keys above it. A swipe down a
terminal hides the keyboard. The home page gets a capsule too, below the
message box, for the right panel's button and what plugins put below the box.
The message box is a glass capsule with round buttons, and Send shows an up
arrow. BB's sheets, such as Snooze's times, float as round cards with round
rows.

On a near-square touch screen, such as a foldable's in any pose or a tablet's,
Mobile Layout puts the buttons of whatever is in front, a thread, the thread
list, the right panel, or the home page, in one strip at the right: glass
circles and a capsule on the status bar's center line. The strip stays put while
the list or the panel slides over the page; its buttons fade into the new ones
and its capsule grows or shrinks as far as the slide has gone. Pages take the
whole screen, top included. A thread's strip has the thread list's button, the
thread's menu, its other buttons, Stop run while the agent works, Attach files,
and a microphone; with the keyboard open, it keeps Stop run. The message box is
hidden at first: a tap on the microphone starts a voice message, another tap
sends it, and Cancel takes Attach files' place meanwhile. A voice message that
fails shows the box, to send it again. While an agent's question has its Other…
field open, the words go into that field instead. A long press shows the box for
typing, and it stays until another long press hides it, after a reload too;
while it records, it shows only the waveform. Files you attach wait in the box,
shown or not, and go with the next voice message. While the box holds something,
Send stands above the microphone and sends it without one, on the first tap
while the keyboard is open. A long press on a button that stands in for one of
BB's works as a right click on BB's. The home page's strip ends with the same
buttons, for a new thread. New thread moves to the thread's menu. The right
panel's tabs stay a row, a glass bar at its foot, and the strip holds Hide right
panel and New tab. The thread list's footer, with the plan limits, and another
page's bar, such as the path in Settings, float at the bottom as glass bars, and
an open foldable on its side keeps the phone layout, a little larger. On a phone
the counts of running servers and shared ports below the home page's message box
are left out.

Dismiss Cards keeps a card hidden through a new count or running time, and
only in the browser where you hid it. The background card comes back when
another kind of work starts, such as an agent beside commands.

UI Polish hides only the editor picker; **Show Git changes and Commit button**
in BB's settings hides Commit. On a Tesla, whose browser reports a mouse, BB
focuses a field only on a tap on it or a key press, so the car's keyboard stays
down when a thread or a tab opens.

Universal Search supports US English and Russian ЙЦУКЕН in both directions,
keeps the input unchanged, and combines matches without duplicate rows. BB has
no way for plugins to extend its search, so in the command palette and thread
search it reads the palette's React row handlers and wraps its thread-search
requests.

BB's thread search leaves out the threads a snooze hides, so Snooze adds them,
matched by title the way BB matches titles, and in both layouts while
Universal Search is on. It wraps the same thread-search requests.

Search Actions ticks **Archived** in thread search's **Filter and sort** menu
once, so archived threads show there too, unless you changed that menu in this
browser. Turning it off leaves the menu as it is. Where a snoozed or archived
row shows BB's **Open in split** hint, Search Actions puts its own action
there: **⌘↵** (**Ctrl+↵** on Windows and Linux) unsnoozes or unarchives the
thread instead of opening it in split. On a thread hidden by a parent's
snooze, **⌘↵** wakes that snooze, which brings the parent back too.

Universal Search, Snooze, and Search Actions check what they read of BB's
search and leave it alone when a BB update changes it.

```sh
bb marketplace add git:https://github.com/rebryk/bb-plugins.git@main
bb plugin install superhuman@sf-plugins
```

Use `bb plugin install .` from this directory instead when working on it
locally.

## Development

```sh
npm ci
npm test
npm run typecheck
npm run build
bb plugin reload superhuman
```

## More San Francisco Plugins

Superhuman is one of the
[San Francisco Plugins](https://github.com/rebryk/bb-plugins), a family of BB
plugins. The others:

- [Bookmarks](../bookmarks): save any chat message and jump back to it from the
  thread's right panel.
- [To-do](../todo): a Notes-style to-do list on the New thread screen and in
  the right panel; snooze a to-do or start a thread from it.
- [Canvas](../canvas): images, text, and drawing in each thread, with
  screenshots your agent can read.
- [Annotate](../annotate): notes on the elements of a page in BB's Browser,
  sent to your agent with a screenshot.
- [Auto Update](../auto-update): updates for the plugins you pick, installed
  every hour, day, or week.
- [Storage Cleaner](../storage-cleaner): what fills your Mac's disk, and
  cleanup of archived threads, worktrees, and caches.
- [Resource Monitor](../resource-monitor): live CPU, RAM, and GPU bars for the
  BB server in the sidebar, with the numbers on hover.
- [San Francisco](../san-francisco): a quiet macOS-style theme after the Aside
  browser, with your pick of the eight macOS accent colors.
- [Pool Usage](../pool-usage): how much of each provider's capacity is in use
  and when it frees up, in the sidebar footer.
