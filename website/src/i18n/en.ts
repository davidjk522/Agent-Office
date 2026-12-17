import type { HomeText } from './types';

export const en: HomeText = {
  title: 'Agent Office: a pixel-art office for your AI agents',
  description:
    'A desktop app that shows your AI agent team at work in a 2D pixel-art office. It runs on your own computer.',
  menu: {
    features: 'Features',
    characters: 'Characters',
    claudeCode: 'Claude Code',
    faq: 'Questions',
    start: 'Try it',
  },
  footer: {
    project: 'Project',
    repository: 'GitHub repository',
    manual: 'User guide',
    issues: 'Report a problem',
    license: 'MIT license',
    note: 'Not an official product of Anthropic or GitHub. Homepage template:',
  },
  hero: {
    title: 'A pixel office where your AI agents come to work',
    subtitle:
      'Every agent gets a character and a desk. As the real work happens, they type, read and walk over to each other, so you can see at a glance who is doing what.',
    repository: 'View on GitHub',
    video: 'The app with five Claude mode characters working and walking between rooms',
    caption: 'This is the app itself, recorded with the sample team and mock activity.',
  },
  features: {
    title: 'What happens in the office is not decoration',
    subtitle: 'Characters move because their agents sent an event.',
    items: [
      {
        title: 'A room for every role',
        description:
          'Import a team and the development, research, review and QA rooms build themselves. Rearrange the furniture and walls as you like.',
      },
      {
        title: 'See who works together',
        description: 'When agents delegate a task or send a message, a line connects their characters.',
      },
      {
        title: 'An exclamation mark means you',
        description: 'When Claude Code waits for permission, a sign appears above its head. Click it to approve or reject.',
      },
      {
        title: 'Workload bars',
        description: 'Running tasks and tool calls show who is busy. What is not known is shown as unknown.',
      },
      {
        title: 'One floor per project',
        description: 'Add a project and the building gains a floor. Take the elevator to look around.',
      },
      {
        title: 'Replay the past',
        description: 'Play back stored events, and end the day with a briefing on commits and costs.',
      },
    ],
  },
  characters: {
    title: 'Who should work here?',
    subtitle: 'Choose a concept and every character changes at once.',
    items: [
      {
        title: 'Claude mode',
        description: 'Headphones, glasses, a beanie, a crown: eight Claudes, each with its own shade and outfit.',
        imageAlt: 'The office and team list in Claude mode',
      },
      {
        title: 'Classic',
        description:
          'The eight original office workers. You can also make a lookalike from the hair and clothing colors in a portrait photo.',
        imageAlt: 'The office and team list with the classic characters',
      },
      {
        title: 'Made from your picture',
        description:
          'Add a picture and the app finds each character and redraws it in pixels, with side, back and walking views.',
        imageAlt: 'Making three characters from one picture',
      },
      {
        title: 'Straight to work',
        description: 'Save the concept and your characters show up at the office. Pick who plays which agent.',
        imageAlt: 'The office with characters made from a picture',
      },
    ],
  },
  claudeCode: {
    title: 'Give Claude Code work without a terminal',
    subtitle: 'It uses the Claude Code installed on your computer and the account you are signed in to.',
    items: [
      {
        title: 'Click a character and choose its folder',
        description: 'Have it ask before every edit, or let it edit files right away.',
      },
      {
        title: 'Press Start Claude Code',
        description: 'The character walks in and sits down. Tell it what to do in the chat.',
      },
      {
        title: 'Drag it to the sofa for a break',
        description: 'This really suspends the Claude Code process. Bring it back to its desk and it carries on.',
      },
    ],
  },
  numbers: {
    title: 'The day in numbers',
    imageAlt: 'The office with statistics for each agent',
    items: [
      { title: 'A record per agent', description: 'Counts tasks, failed tool calls and edited files.' },
      { title: 'Budget warnings', description: 'Set a daily budget and the coffee machine shows how much is used.' },
      { title: 'GitHub mailbox', description: 'Drag an issue or pull request onto a character to assign it.' },
    ],
  },
  start: {
    title: 'Try it now',
    subtitle: 'You need Git and Node.js 22.13 or newer. There is no installer yet, so the app runs from source.',
    copy: 'Copy',
    copied: 'Copied',
    items: [
      { title: 'Bring in a team', description: 'Click <b>Sample team</b> in the Team tab and five agents move in.' },
      { title: 'Watch it move', description: '<b>Start mock activity</b> in the Setup tab needs no connection.' },
      { title: 'Connect real work', description: 'Use Claude Code, the VS Code extension, MCP or the HTTP API.' },
    ],
  },
  faq: {
    title: 'Questions',
    items: [
      {
        title: 'Does my code or conversation leave my computer?',
        description:
          'The app keeps its records on your computer only. If you turn on weather, it sends the place you entered to Open-Meteo. Claude Code talks to its own service as usual, and the GitHub mailbox uses the GitHub CLI you have installed.',
      },
      {
        title: 'Do I need Claude Code?',
        description:
          'No. You can look around with mock activity, and other agents can report their work through MCP tools or the local HTTP API.',
      },
      {
        title: 'Which operating systems does it run on?',
        description: 'It is an Electron app, developed and tested on Windows. macOS and Linux have not been tried yet.',
      },
      {
        title: 'Where do my pictures go?',
        description:
          'They are read inside the app window and never uploaded or saved. Only the small pixel characters are kept. Please use pictures you have the right to use.',
      },
      {
        title: 'Can I use and change the code?',
        description: 'Yes. It is open source under the MIT license, for personal and commercial use.',
      },
    ],
  },
};
