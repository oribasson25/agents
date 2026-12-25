export default {
  id: 'jarvis',
  label: "WhatsApp agent",
  title: "The WhatsApp agent",
  screen: 'jarvis',
  where: '[[Channels|ערוצים]] › [[WhatsApp agent]]',
  who: 'The organization’s admins only',
  keywords: ['whatsapp', 'qr', 'linked device', 'jarvis', 'group', 'whatsapp group', 'personal assistant', 'birthday', 'reminder', 'וואטסאפ', 'ווטסאפ', 'קבוצה', 'קבוצת וואטסאפ', 'ג׳רוויס', 'סריקת QR', 'תזכורת', 'יום הולדת'],
  about: `WhatsApp numbers linked the way WhatsApp on a computer is: by scanning a QR code with the phone that holds the number. No Meta account is needed. Each number answers private chats with an AI Agent you pick, and the people you put on its **Jarvis list** get their own private assistant (a Jarvis) instead, with its own personality, memory and morning brief. In groups it can stay quiet, answer only when addressed, join in by itself, or answer every message; it can also post scheduled messages, reminders and birthday greetings.

This is the quick route for a number your team already uses. For a business number on Meta's official Cloud API, connect it on the AI Agent's [WhatsApp](#whatsapp) tab instead.

The screen is in English in both languages, and only the organization’s admins see it.

> **Careful:** The phone that holds the number has to stay online now and then, as with WhatsApp on a computer. If WhatsApp signs the device out, the number shows it and needs a new scan.`,
  tasks: [
    {
      id: 'link',
      title: 'Link a WhatsApp number by scanning a QR code',
      steps: `1. Open [[WhatsApp agent]] and press [[Link a number]].
2. Write a name in [[Name it]], choose whose AI Agents it may use under [[AI Agents from the account]], and press [[Continue to QR]].
3. On the phone that holds the number, open WhatsApp › [[Linked devices]] › Link a device, and point the camera at the code.
4. When it shows [[Connected]], press [[Set up who answers]].`,
    },
    {
      id: 'who-answers',
      title: 'Choose who answers private chats on a number',
      steps: `1. Open [[WhatsApp agent]] and press the number.
2. On [[Private chats]], under [[Who answers on this number]], choose [[AI Agent + Jarvis list]] (everyone gets an AI Agent, the list gets Jarvis) or [[Jarvis only]] (only people on the list get answers).
3. For the first, pick the [[AI Agent for everyone else]]. It takes effect on the next message, with no new scan.
4. To check, type a number in [[Check a number]] and read [[Answered by]].`,
    },
    {
      id: 'jarvis-person',
      title: 'Give someone their own private Jarvis',
      steps: `1. Open [[WhatsApp agent]], press the number, and go to [[Private chats]].
2. Under [[Jarvis list]], press [[Add person]], write their [[Name]] and [[WhatsApp number]], and press [[Add and set up]].
3. On their page, write Jarvis's [[Prompt]] (its personality), [[What Jarvis calls them]], their [[Time zone]], a morning brief time and [[Quiet hours]].
4. To take them off the list, press [[Remove from list]].`,
    },
    {
      id: 'group',
      title: 'Choose how it takes part in a WhatsApp group',
      steps: `1. Open [[WhatsApp agent]], press the number, and go to [[Groups]]. Press the group.
2. Under [[How it takes part]], choose [[Off]] (reads only), [[Only when addressed]], [[Decides by itself]] or [[Every message]]. Set the reply length and emoji reactions under it.
3. Under [[Who speaks here]], pick the [[AI Agent]], and write [[Instructions for this group]] if it should act differently there; press [[Save instructions]].
4. [[Settings for all groups]] (on the [[Groups]] tab) holds the [[Name it answers to]], [[Other words that call it]] and quiet hours.`,
    },
    {
      id: 'group-knowledge',
      title: 'Teach it what a group is about',
      steps: `1. On a phone in the group: group info › [[Export chat]] › Without media.
2. Open the group in [[WhatsApp agent]] and, under [[What it knows about the group]], press [[Import chat export]] and pick the .zip or .txt. Keep the page open while it reads.
3. Read how many messages it found and the estimated cost, and press [[Learn the group]].
4. [[View and edit]] shows what it learned; change it and press [[Save]], or [[Forget it]].`,
    },
    {
      id: 'group-schedule',
      title: 'Post a scheduled message or reminder in a group',
      steps: `1. Open the group in [[WhatsApp agent]].
2. Under [[Scheduled messages and reminders]], press [[Add a message]].
3. Write the message, choose the day ([[On]] a weekday, or [[On day]] of the month) and the time, and save. [[Send now]] posts it at once.`,
    },
    {
      id: 'birthdays',
      title: 'Greet people in a group on their birthday',
      steps: `1. Open the group in [[WhatsApp agent]] › [[Birthdays and dates]].
2. Press [[Upload Excel or CSV]] with names and dates, or [[Add one]] at a time.
3. Switch on [[Congratulate on the day]], choose [[Every day at]] (the time), write the greeting ({name} is filled in) and press [[Save greeting]].`,
    },
    {
      id: 'unlink',
      title: 'Unlink or delete a number',
      steps: `1. Open [[WhatsApp agent]], press the number, and go to [[Connection]].
2. Under [[Danger zone]], press [[Unlink]] (it stops answering; link it again with a new scan) or [[Delete]] (the number and its settings are removed).`,
    },
  ],
};
