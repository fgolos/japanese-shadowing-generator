# Functional Specification

## Japanese Shadowing Audio Generator

**Document status:** Initial functional specification
**Primary user:** A Japanese learner
**Purpose:** Define what the application should do from the userвЂ™s perspective, without prescribing how it should be built.

---

## 1. Product overview

The application generates complete Japanese shadowing lessons from a topic entered by the user.

The user provides a grammar point, vocabulary topic, conversational situation, or other Japanese-learning subject, such as:

```text
пЅћгЃџг‚ЉпЅћгЃџг‚ЉгЃ™г‚‹
```

The user then clicks a single button.

The application generates:

* a Japanese shadowing script;
* spoken audio for the complete lesson;
* a synchronized transcript that follows the audio;
* downloadable files suitable for standalone use.

The finished lesson should be usable in two main ways:

1. **Audio-only listening**, especially on an iPhone while driving or walking.
2. **Interactive study**, with the user listening on a laptop or phone while following a transcript that highlights and scrolls in synchronization with the audio.

The application should minimize manual work. The user should not need to copy text between tools, configure speech settings for every lesson, manually create timestamps, or assemble audio files.

---

# 2. Product goals

The application should:

* turn a short topic into a complete shadowing lesson;
* generate lessons appropriate for the userвЂ™s Japanese level;
* create natural, clear Japanese audio;
* structure lessons specifically for shadowing practice;
* allow immediate use without mandatory editing;
* support both focused study and passive listening;
* keep generated lessons accessible in a personal library;
* make repeated generation simple and consistent.

---

# 3. Primary user profile

The initial product is designed for one user.

The user:

* studies Japanese at approximately Genki Lesson 16 level;
* understands beginner and lower-intermediate grammar;
* wants to improve listening, pronunciation, rhythm, speaking fluency, and automatic sentence production;
* prefers Japanese-only lesson audio;
* wants vocabulary and grammar to remain within a manageable level;
* wants lessons of approximately five minutes;
* may use the audio while driving and therefore must not need to interact with the screen during playback;
* also wants an interactive transcript for more focused practice;
* may later want to adjust or regenerate lessons.

The initial version does not need to support multiple public users, teachers, classes, subscriptions, payments, or social features. Humanity can survive without turning this into another platform economy.

---

# 4. Core user journey

## 4.1 Generate a lesson

The user opens the application and sees a simple lesson-generation form.

The user:

1. enters a topic;
2. optionally reviews or changes lesson settings;
3. clicks **Generate lesson**;
4. sees that generation is in progress;
5. receives a completed lesson containing:

   * title;
   * script;
   * audio player;
   * synchronized transcript;
   * download options.

Example input:

```text
пЅћгЃџг‚ЉпЅћгЃџг‚ЉгЃ™г‚‹
```

Example result:

```text
Title: дј‘гЃїгЃ®ж—ҐгЃ«дЅ•г‚’гЃ—гЃѕгЃ™гЃ‹

Audio duration: 5:12

Script:
дј‘гЃїгЃ®ж—ҐгЃЇгЂЃжњ¬г‚’иЄ­г‚“гЃ г‚ЉгЂЃж з”»г‚’и¦‹гЃџг‚ЉгЃ—гЃѕгЃ™гЂ‚
...
```

---

## 4.2 Listen with synchronized transcript

The user opens a completed lesson and starts playback.

During playback:

* the currently spoken line or phrase is visually highlighted;
* the transcript automatically scrolls as playback progresses;
* the user can manually scroll without permanently breaking synchronization;
* the user can click or tap a transcript segment to jump to that point in the audio;
* the current playback position remains clearly visible;
* repeated sentences appear as separate spoken segments when appropriate.

The synchronized transcript should support phrase-level or sentence-level highlighting.

Word-by-word highlighting is not required for the initial version.

---

## 4.3 Listen to audio independently

The user can download the completed audio as a single file.

The audio file should:

* contain the entire lesson;
* play in standard audio applications;
* work on an iPhone;
* be suitable for listening while driving;
* not require the application to remain open;
* include sensible pauses and repetitions;
* not depend on visual instructions.

The user should also be able to play the audio directly inside the application.

---

## 4.4 Reopen previous lessons

Generated lessons should appear in a personal lesson library.

For each lesson, the library should show:

* lesson title;
* original topic;
* creation date;
* audio duration;
* generation status.

The user should be able to:

* open a lesson;
* play it again;
* download its audio;
* view its script;
* delete it;
* regenerate it;
* duplicate it as the basis for a new lesson.

---

# 5. Lesson-generation input

## 5.1 Required input

The only required field is:

### Topic

The topic may be:

* a grammar point;
* a vocabulary theme;
* a real-life situation;
* a communication goal;
* a combination of these.

Examples:

```text
пЅћгЃџг‚ЉпЅћгЃџг‚ЉгЃ™г‚‹
```

```text
Talking about what I did last weekend
```

```text
At a Japanese restaurant
```

```text
Difference between гЃЁжЂќгЃ„гЃѕгЃ™ and гЃЁиЁЂгЃ„гЃѕгЃ—гЃџ
```

```text
Weather vocabulary
```

The application should accept topics entered in English, Japanese, or Russian.

The generated shadowing lesson itself should remain Japanese-only unless the user changes that preference.

---

## 5.2 Optional generation settings

The user may optionally adjust:

* approximate lesson duration;
* difficulty level;
* speaking speed;
* voice;
* number of repetitions;
* pause length;
* whether to include a slow-practice section;
* whether to include a natural-speed section;
* whether to include furigana in the visible script;
* whether to include explanations outside the audio;
* whether to focus on formal, polite, casual, or mixed Japanese.

The application should provide sensible defaults so that these settings do not need to be changed for every lesson.

Advanced settings should not clutter the primary generation screen.

---

# 6. Default lesson settings

The application should initially use the following defaults.

| Setting                         | Default                                  |
| ------------------------------- | ---------------------------------------- |
| Lesson duration                 | Approximately 5 minutes                  |
| Audio language                  | Japanese only                            |
| Script language                 | Japanese                                 |
| Difficulty                      | Approximately Genki Lesson 16            |
| Speaking style                  | Clear, natural Japanese                  |
| Initial sentence complexity     | Short and simple                         |
| Progression                     | Gradually longer and more natural        |
| Repetition                      | Important phrases repeated several times |
| Slow section                    | Included                                 |
| Repeat-after-audio pauses       | Included                                 |
| Shadowing section               | Included                                 |
| Natural-speed section           | Included                                 |
| Headings spoken aloud           | No                                       |
| Sentence numbering spoken aloud | No                                       |
| Translation spoken aloud        | No                                       |
| Transcript synchronization      | Phrase or sentence level                 |
| Downloadable audio              | Yes                                      |
| Downloadable script             | Yes                                      |

The application should remember the userвЂ™s most recently used settings.

---

# 7. Shadowing lesson structure

Each generated lesson should follow a consistent pedagogical structure.

The exact number of sentences may vary depending on the topic and lesson duration.

## 7.1 Opening

The lesson should begin directly with useful Japanese.

It should not include unnecessary spoken interface text such as:

```text
Lesson one.
Sentence number one.
Please repeat.
Now we will begin.
```

A short natural introduction may be included when useful.

Example:

```text
д»Љж—ҐгЃЇгЂЃдј‘гЃїгЃ®ж—ҐгЃ®йЃЋгЃ”гЃ—ж–№гЃ«гЃ¤гЃ„гЃ¦и©±гЃ—гЃѕгЃ™гЂ‚
```

---

## 7.2 Short sentence practice

The lesson should begin with short, easy examples using the target grammar or vocabulary.

Example:

```text
жњ¬г‚’иЄ­г‚“гЃ г‚ЉгЃ—гЃѕгЃ™гЂ‚
```

```text
ж з”»г‚’и¦‹гЃџг‚ЉгЃ—гЃѕгЃ™гЂ‚
```

Each sentence may be:

* spoken slowly;
* followed by a pause;
* repeated.

---

## 7.3 Expanded sentence practice

The same language should then appear in slightly longer sentences.

Example:

```text
дј‘гЃїгЃ®ж—ҐгЃЇгЂЃжњ¬г‚’иЄ­г‚“гЃ г‚ЉгЂЃж з”»г‚’и¦‹гЃџг‚ЉгЃ—гЃѕгЃ™гЂ‚
```

The lesson should gradually introduce:

* longer phrases;
* more natural rhythm;
* connected ideas;
* realistic contexts.

---

## 7.4 Repeat-after-audio practice

Some phrases should be followed by enough silence for the user to repeat them aloud.

The pause should feel intentional and long enough for a learner at the selected level.

The lesson should not verbally announce every pause.

---

## 7.5 Shadowing practice

Key sentences should be spoken again at a suitable speed for simultaneous repetition.

The user should be able to speak along with the audio rather than waiting until the sentence ends.

---

## 7.6 Natural-speed section

The lesson should end with a more natural version of the material.

This may be:

* a short monologue;
* a small dialogue;
* a connected paragraph;
* a recap of earlier sentences.

It should use the target language repeatedly without becoming unnaturally repetitive.

---

## 7.7 Closing

The lesson may end naturally, but should avoid long spoken conclusions or motivational speeches.

The finished audio should remain primarily practice material.

---

# 8. Script-generation requirements

The generated script must:

* focus clearly on the requested topic;
* use the target grammar or vocabulary repeatedly;
* remain suitable for the selected Japanese level;
* begin with simpler language;
* gradually increase in complexity;
* sound natural in Japanese;
* avoid awkward textbook-style repetition when possible;
* avoid unexplained advanced grammar;
* avoid unnecessary English;
* avoid spoken headings and sentence numbers;
* be long enough to match the requested duration;
* contain clear divisions suitable for synchronized playback;
* support useful pauses and repetitions.

The application should avoid generating:

* vocabulary far above the selected level without good reason;
* sentences that are grammatically correct but unnatural;
* long explanations in Japanese instead of shadowing material;
* unrelated content;
* excessively childish content unless the topic requires it;
* repetitive examples that differ only by replacing one noun;
* translations inside the audio;
* meta-comments from the AI.

---

# 9. Script presentation

The completed script should be displayed in a clean reading view.

The user should be able to see:

* lesson title;
* topic;
* full Japanese transcript;
* clear separation between spoken segments;
* current highlighted segment;
* optional furigana;
* optional section labels that are visible but not spoken.

Possible visible section labels:

```text
Short practice
Repeat after the audio
Shadowing
Natural speed
```

These labels may be presented in the interface language chosen by the user.

The user should be able to copy the full script.

The user should also be able to download it in a common text format.

---

# 10. Audio requirements

The generated audio should:

* contain the complete lesson;
* use one consistent Japanese voice by default;
* have clear pronunciation;
* sound natural rather than robotic where possible;
* use appropriate sentence rhythm;
* include intentional pauses;
* avoid clipping;
* avoid unexpectedly loud or quiet sections;
* avoid duplicated or missing segments;
* preserve the intended order of the script;
* have a filename based on the lesson title or topic;
* be downloadable as one complete audio file.

The application should display:

* total duration;
* current playback time;
* remaining time or full duration;
* playback progress;
* playback controls.

The player should support:

* play;
* pause;
* seek;
* jump forward;
* jump backward;
* playback-speed adjustment;
* restarting the current segment.

---

# 11. Synchronized transcript requirements

While audio is playing:

* the active spoken segment must be highlighted;
* the active segment should remain visible;
* the transcript should automatically move as the lesson progresses;
* clicking a segment should move playback to that segment;
* seeking in the audio should update the highlighted segment;
* pausing should retain the current highlight;
* resuming should continue synchronization;
* changing playback speed should not break synchronization.

The user should be able to disable automatic scrolling.

Manual scrolling should not stop playback.

After a short period without manual interaction, the user may be offered a way to return to the current segment.

---

# 12. Generation progress

After the user clicks **Generate lesson**, the application should show a clear progress state.

The user should understand that the application is working.

Possible progress stages may be described in user-friendly language, such as:

```text
Creating the lesson script
Preparing the audio
Synchronizing the transcript
Finalizing your lesson
```

The user should not see raw system messages, internal service names, technical logs, or implementation terminology.

The application should prevent accidental duplicate generation caused by repeated button presses.

The user should be able to leave the lesson page and return without losing a successfully completed lesson.

---

# 13. Generation review and editing

A generated lesson should be immediately usable.

The user should not be required to approve the script before audio is created.

However, after generation, the user should be able to choose:

* **Use lesson as generated**
* **Edit script**
* **Regenerate complete lesson**
* **Regenerate audio only**
* **Create alternative version**

When editing the script, the user should be warned that changing spoken text requires the audio and synchronization to be regenerated.

The user should be able to correct:

* a sentence;
* vocabulary;
* punctuation;
* section order;
* repetition count;
* pause behavior.

The initial version may support basic text editing rather than a complex audio editor.

---

# 14. Lesson library

The application should keep a list of generated lessons.

## 14.1 Library information

Each lesson entry should show:

* title;
* topic;
* date created;
* duration;
* status;
* optional tags;
* whether audio is available.

## 14.2 Library actions

The user should be able to:

* open;
* play;
* rename;
* duplicate;
* regenerate;
* download;
* delete.

Deletion should require confirmation.

The application should clearly distinguish:

* completed lessons;
* lessons still being generated;
* lessons that failed.

---

# 15. Search and organization

The lesson library should support basic search.

The user should be able to search by:

* title;
* topic;
* grammar point;
* visible script text.

The user may also organize lessons using tags.

Example tags:

```text
Grammar
Genki 16
Daily life
Past tense
Conversation
```

Advanced folders and complex categorization are not required initially.

---

# 16. Downloads and external use

The user should be able to download:

* complete audio;
* complete Japanese script;
* optionally a combined lesson package containing both.

The audio download should work without requiring the transcript.

The downloaded script should preserve:

* title;
* section structure;
* spoken text;
* optional timing information if included.

The application should use sensible filenames.

Example:

```text
tari-tari-suru-shadowing.mp3
```

```text
tari-tari-suru-script.txt
```

---

# 17. Mobile use

The application should work comfortably on an iPhone.

On mobile, the user should be able to:

* enter a topic;
* generate a lesson;
* play audio;
* follow the synchronized transcript;
* download or share audio;
* open previous lessons;
* change playback speed;
* use large, easily tappable controls.

The transcript should remain readable on a small screen.

The core player controls should not require precise tapping.

The interface should avoid unnecessary sidebars, tiny icons, dense tables, and other desktop habits inflicted upon phones by people who apparently resent thumbs.

---

# 18. Driving and audio-only use

The audio should be designed so that it remains useful without looking at the screen.

For driving use:

* important instructions should be implicit in the structure;
* pauses should make sense without visual cues;
* sentence repetitions should be understandable;
* the audio should not require pressing buttons during the lesson;
* section transitions should not be confusing;
* the user should be able to download the full lesson before driving.

The application must not encourage screen interaction while driving.

---

# 19. User preferences

The application should allow the user to save default preferences.

Preferences may include:

* lesson length;
* level;
* voice;
* audio speed;
* pause duration;
* repetition count;
* use of furigana;
* interface language;
* formal or casual Japanese;
* default download format;
* automatic scrolling behavior.

Saved preferences should be applied to new lessons automatically.

The user should be able to restore default settings.

---

# 20. Interface language

The application interface should initially support English.

Future support may include Russian.

The Japanese lesson content remains Japanese regardless of interface language, unless the user explicitly requests explanations or translations.

The application should preserve Japanese characters correctly in:

* displayed text;
* filenames;
* downloads;
* saved lessons;
* search.

---

# 21. Error handling

When generation fails, the application should:

* explain the problem in plain language;
* preserve the entered topic and selected settings;
* allow retrying;
* avoid creating a broken lesson in the completed library;
* avoid charging or processing the same request repeatedly where possible.

Possible user-facing messages:

```text
The lesson script could not be generated. Your topic and settings have been preserved.
```

```text
The script was created, but the audio could not be completed. You can retry audio generation.
```

```text
Some audio segments are missing. The lesson has not been marked as complete.
```

The user should not see:

* raw code errors;
* internal identifiers;
* stack traces;
* authentication details;
* service configuration messages.

---

# 22. Content-quality checks

Before marking a lesson complete, the application should verify that:

* a script exists;
* the script is not empty;
* the requested topic is represented;
* audio exists;
* all intended spoken segments are present;
* transcript segments correspond to audio segments;
* timestamps are in the correct order;
* the lesson duration is reasonably close to the requested duration;
* no segment is duplicated accidentally;
* no segment is omitted accidentally;
* download files are available.

The application should identify incomplete lessons as failed or partially completed rather than presenting them as ready.

---

# 23. Accessibility and usability

The application should:

* use readable text sizes;
* provide strong visual distinction for highlighted text;
* not rely only on color to communicate the active segment;
* support keyboard controls on a laptop;
* provide clear focus states;
* use labelled controls;
* allow audio control without a mouse;
* remain usable at browser zoom levels above 100%;
* avoid flashing or distracting animation.

Suggested keyboard actions:

| Key         | Action          |
| ----------- | --------------- |
| Space       | Play or pause   |
| Left arrow  | Jump backward   |
| Right arrow | Jump forward    |
| Up arrow    | Increase volume |
| Down arrow  | Decrease volume |

Keyboard shortcuts should not interfere with editing text fields.

---

# 24. Privacy expectations

The application is initially intended for private personal use.

The user should understand:

* what lesson data is saved;
* whether generated scripts are retained;
* whether generated audio is retained;
* how to delete lessons;
* whether deletion removes both script and audio.

The application should not make generated lessons public by default.

There should be no public sharing, community feed, public profile, or searchable lesson catalogue in the initial version.

---

# 25. Initial release scope

## 25.1 Included

The initial usable version should include:

* topic entry;
* default lesson settings;
* one-button lesson generation;
* Japanese script generation;
* complete Japanese audio generation;
* approximately five-minute lessons;
* phrase-level or sentence-level transcript synchronization;
* audio playback;
* playback-speed control;
* transcript highlighting;
* automatic transcript scrolling;
* audio download;
* script download;
* basic lesson library;
* reopening completed lessons;
* retrying failed generation;
* mobile-friendly layout;
* basic editing and regeneration.

---

## 25.2 Not required initially

The following are outside the first release:

* public user registration;
* multiple-user collaboration;
* teachers assigning lessons;
* payments;
* subscriptions;
* public lesson sharing;
* native iPhone or Android applications;
* pronunciation scoring;
* microphone recording;
* speech recognition;
* word-by-word highlighting;
* automatic podcast publishing;
* social features;
* gamification;
* streaks;
* achievements;
* AI chat inside the application;
* complex lesson analytics;
* full curriculum planning.

These may be considered later, once the core button actually produces a good lesson instead of merely producing product strategy slides.

---

# 26. Future possibilities

Possible later features include:

* private podcast feed;
* offline lesson library;
* recording the userвЂ™s own voice;
* comparing recorded speech with the generated audio;
* pronunciation feedback;
* word-level highlighting;
* repeat-current-sentence mode;
* automatic looping of difficult segments;
* adjustable silence during playback;
* vocabulary extraction;
* grammar explanations;
* English or Russian translation view;
* furigana toggle;
* lesson playlists;
* automatic weekly lesson generation;
* lessons based on personal diary entries;
* lessons based on recent conversations;
* progression tracking;
* integration with Anki;
* exporting vocabulary cards;
* alternative speaker voices;
* two-speaker dialogues;
* conversational role-play lessons.

---

# 27. Acceptance criteria

The first release should be considered functionally successful when the following scenario works:

1. The user opens the application.
2. The user enters:

```text
пЅћгЃџг‚ЉпЅћгЃџг‚ЉгЃ™г‚‹
```

3. The user clicks **Generate lesson** once.
4. The application visibly indicates progress.
5. A complete lesson is produced without further manual steps.
6. The lesson contains an appropriate Japanese script.
7. The script begins with simple examples and becomes gradually more complex.
8. Important phrases are repeated.
9. The audio lasts approximately five minutes.
10. The user can play the complete audio.
11. The transcript highlights the currently spoken segment.
12. The transcript follows playback when the user seeks forward or backward.
13. The transcript scrolls automatically.
14. The user can click a transcript segment to jump to it.
15. The user can download the audio as one file.
16. The downloaded audio plays on an iPhone.
17. The user can download or copy the script.
18. The lesson appears in the personal library.
19. The user can reopen and replay it later.
20. The user can edit or regenerate the lesson if dissatisfied.

---

# 28. Copilot assignment

Based on this functional specification:

1. Review the requirements and identify ambiguities, contradictions, missing decisions, and functional risks.
2. Propose a technical design and suitable architecture.
3. Recommend an implementation sequence that produces a usable prototype early.
4. Separate essential first-release functionality from later enhancements.
5. Identify any requirements that may be difficult, expensive, unreliable, or dependent on external services.
6. Recommend how synchronized audio and transcript playback should work.
7. Recommend how downloadable audio and mobile use should be handled.
8. Recommend how generation progress, partial failures, retries, and saved lessons should work.
9. Do not begin implementing the entire application immediately.
10. First produce:

* proposed architecture;
* data-flow overview;
* major components;
* development milestones;
* risks;
* unresolved questions;
* acceptance-testing approach.
