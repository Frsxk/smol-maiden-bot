import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Client, MessageReferenceType } from 'discord.js';
import type { APIEmbed, InteractionEditReplyOptions, InteractionReplyOptions, Message, MessageReplyOptions } from 'discord.js';
import { prefixCommands as utilityCommands } from '../src/commands/utility';
import { executePrefixHelp, executeSlashHelp, executeSlashPing, prefixCommands, slashCommands } from '../src/commands/bot';
import type { HelpMessage, HelpInteraction, PingInteraction } from '../src/commands/bot';
import type { AppContext, PrefixCommand } from '../src/commands/types';
import { loadConfig } from '../src/config';

function context(prefix = 'sm '): AppContext {
    const hidden: PrefixCommand = {
        name: 'private-command', aliases: [], usage: 'private-command', category: 'lmao',
        description: 'Owner command', ownerOnly: true, async execute() {},
    };
    const commands = [...prefixCommands, hidden];
    return {
        client: new Client({ intents: [] }),
        config: { ...loadConfig({ OWNER_ID: '111111111111111111' }), botPrefix: prefix },
        registry: {
            prefix: commands, slash: slashCommands,
            prefixLookup: new Map(commands.flatMap(command => [command.name, ...command.aliases].map(name => [name, command] as const))),
            slashLookup: new Map(slashCommands.map(command => [command.name, command])),
        },
        lifecycle: { track: promise => promise, registerCleanup: () => () => {} },
    };
}

function embedOf(options: MessageReplyOptions | InteractionReplyOptions | InteractionEditReplyOptions): APIEmbed {
    const embed = options.embeds?.[0];
    assert.ok(embed);
    return 'toJSON' in embed ? embed.toJSON() : embed;
}

function prefixReply() {
    const replies: MessageReplyOptions[] = [];
    const message: HelpMessage = { author: { id: 'visitor' }, async reply(options) { replies.push(options); } };
    return { message, replies };
}

function slashReply(name: string | null = null) {
    const replies: InteractionReplyOptions[] = [];
    const interaction: HelpInteraction = {
        user: { id: 'dm-visitor' }, options: { getString: () => name },
        async reply(options) { replies.push(options); },
    };
    return { interaction, replies };
}

test('prefix overview replies once without needing guild or member and counts commands, not aliases or private categories', async () => {
    const f = prefixReply();
    await executePrefixHelp(context(), f.message, []);
    assert.equal(f.replies.length, 1);
    const embed = embedOf(f.replies[0]!);
    assert.ok(embed.description?.includes('`sm help <command>`'));
    assert.ok(embed.description?.includes('**Prefix commands:** 4\n**Slash commands:** 2'));
    assert.equal(embed.description?.includes('sm  help'), false);
    assert.equal(JSON.stringify(embed).includes('private-command'), false);
    assert.deepEqual(f.replies[0]?.allowedMentions, { repliedUser: false });
});

test('prefix help resolves mixed-case canonical names and aliases with original metadata', async () => {
    for (const name of ['HELP', 'CoMmAnDs', 'H']) {
        const f = prefixReply();
        await executePrefixHelp(context(), f.message, [name]);
        assert.equal(f.replies.length, 1);
        const embed = embedOf(f.replies[0]!);
        assert.equal(embed.title, 'Smol Maiden Help | `help` Command');
        assert.equal(embed.fields?.find(field => field.name === 'Aliases')?.value, '`h`, `commands`');
        assert.equal(embed.fields?.find(field => field.name === 'Usage')?.value, '`sm help <command>`');
    }
});

test('unknown prefix help preserves the supplied name and concatenates configured prefix exactly', async () => {
    for (const prefix of ['sm ', '!']) {
        const f = prefixReply();
        await executePrefixHelp(context(prefix), f.message, ['MiSsInG']);
        assert.equal(f.replies.length, 1);
        assert.equal(f.replies[0]?.content, `I don't have a command called \`MiSsInG\`. Run \`${prefix}help\` to see everything I can do.`);
        assert.deepEqual(f.replies[0]?.allowedMentions, { parse: [], repliedUser: false });
    }
});

test('slash help overview works without a member or guild and hides private categories from counts', async () => {
    const f = slashReply();
    await executeSlashHelp(context(), f.interaction);
    assert.equal(f.replies.length, 1);
    const embed = embedOf(f.replies[0]!);
    assert.ok(embed.description?.includes('<@dm-visitor>'));
    assert.ok(embed.description?.includes('**Prefix commands:** 4\n**Slash commands:** 2'));
    assert.deepEqual(embed.fields?.map(field => field.name), ['🤖 - Bot Slash Commands', '🛠 - Utility Slash Commands']);
});

test('slash help resolves mixed case and acknowledges unknown commands once', async () => {
    const known = slashReply('PiNg');
    await executeSlashHelp(context(), known.interaction);
    assert.equal(known.replies.length, 1);
    assert.equal(embedOf(known.replies[0]!).title, 'Smol Maiden Help | `ping` Slash Command');
    const unknown = slashReply('MiSsInG');
    await executeSlashHelp(context(), unknown.interaction);
    assert.equal(unknown.replies.length, 1);
    assert.deepEqual(unknown.replies[0], { content: 'I don\'t have a slash command called "MiSsInG".', allowedMentions: { parse: [] } });
});

test('slash ping acknowledges exactly once, fetches the acknowledged response and edits it', async () => {
    const calls: string[] = [];
    const edits: InteractionEditReplyOptions[] = [];
    const interaction: PingInteraction = {
        createdTimestamp: 1000,
        async reply(options) { calls.push('reply'); assert.deepEqual(options, { content: '🏓 Pinging...' }); },
        async fetchReply() { calls.push('fetch'); return { createdTimestamp: 1042 }; },
        async editReply(options) { calls.push('edit'); edits.push(options); },
    };
    await executeSlashPing(context(), interaction);
    assert.deepEqual(calls, ['reply', 'fetch', 'edit']);
    assert.equal(edits[0]?.content, null);
    assert.equal(embedOf(edits[0]).fields?.find(field => field.name === 'Time')?.value, '42ms');
});

const TIME_GUILD = '111111111111111111';
const TIME_CHANNEL = '222222222222222222';
const TIME_TARGET = '333333333333333333';
const OTHER_CHANNEL = '444444444444444444';

function timeFixture(reference: Message['reference'] = null) {
    const command = utilityCommands.find(entry => entry.name === 'time');
    assert.ok(command);
    const reads: string[] = [];
    const replies: MessageReplyOptions[] = [];
    const source = { createdTimestamp: 1042 };
    const message = {
        guildId: TIME_GUILD, channelId: TIME_CHANNEL, reference,
        guild: { channels: { async fetch() {
            reads.push('guild channel lookup');
            return { isTextBased: () => true, messages: { async fetch() { reads.push('other message lookup'); return source; } } };
        } } },
        channel: { messages: { async fetch(id: string) { reads.push(id); return source; } } },
        async fetchReference() { reads.push('reference lookup'); return source; },
        async reply(options: MessageReplyOptions) { replies.push(options); },
    } as unknown as Message<true>;
    return { reads, replies, execute: (args: string[]) => command.execute(context(), message, args) };
}

test('time rejects a link to a different channel without looking it up', async () => {
    const f = timeFixture();
    await f.execute(['R', `https://discord.com/channels/${TIME_GUILD}/${OTHER_CHANNEL}/${TIME_TARGET}`]);
    assert.deepEqual(f.reads, []);
    assert.equal(f.replies.length, 1);
    assert.match(embedOf(f.replies[0]!).fields?.[0]?.value ?? '', /this channel/i);
});

test('time rejects a reference to a different channel without looking it up', async () => {
    const f = timeFixture({ type: MessageReferenceType.Default, guildId: TIME_GUILD, channelId: OTHER_CHANNEL, messageId: TIME_TARGET });
    await f.execute(['R']);
    assert.deepEqual(f.reads, []);
    assert.equal(f.replies.length, 1);
    assert.match(embedOf(f.replies[0]!).fields?.[0]?.value ?? '', /this channel/i);
});

test('time resolves same-channel links, IDs and replies from the current message manager', async () => {
    const cases = [
        { reference: null, args: ['R', `https://discord.com/channels/${TIME_GUILD}/${TIME_CHANNEL}/${TIME_TARGET}`] },
        { reference: null, args: ['R', TIME_TARGET] },
        { reference: { type: MessageReferenceType.Default, guildId: TIME_GUILD, channelId: TIME_CHANNEL, messageId: TIME_TARGET }, args: ['R'] },
    ];
    for (const { reference, args } of cases) {
        const f = timeFixture(reference);
        await f.execute(args);
        assert.deepEqual(f.reads, [TIME_TARGET]);
        assert.equal(f.replies.length, 1);
        assert.equal(embedOf(f.replies[0]!).fields?.find(field => field.name === 'Result:')?.value, '<t:1:R>');
    }
});

test('slash ping never retries acknowledgement after a response failure', async () => {
    for (const failure of ['reply', 'fetch', 'edit']) {
        const calls: string[] = [];
        const error = new Error(failure);
        function record(step: string): void { calls.push(step); if (step === failure) throw error; }
        const interaction: PingInteraction = {
            createdTimestamp: 1000,
            async reply() { record('reply'); },
            async fetchReply() { record('fetch'); return { createdTimestamp: 1042 }; },
            async editReply() { record('edit'); },
        };
        await assert.rejects(executeSlashPing(context(), interaction), error);
        assert.deepEqual(calls, ['reply', 'fetch', 'edit'].slice(0, ['reply', 'fetch', 'edit'].indexOf(failure) + 1));
    }
});
