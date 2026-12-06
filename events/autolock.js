module.exports = { ver: '2.14.6' };

const { PermissionFlagsBits, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const { getPrefixForServer, loadToggleableFeatures, getDelay, getTimer, saveActiveLock, removeActiveLock, getActiveLock, getEventList, loadBlacklistedChannels, getCustomList, getlulRoleId } = require('../mongoUtils');
const { P2, Pname, P2a, P2a_P, hat, Seal } = require('../utils');

const lockCooldowns = new Map();
const errorCooldowns = new Map();
const unlockIntervals = new Map();

const CHANNEL_COOLDOWN_MS = 10 * 1000;

function cleanupChannel(channelId) {
    lockCooldowns.delete(channelId);
    errorCooldowns.delete(channelId);
    const interval = unlockIntervals.get(channelId);
    if (interval) {
        clearInterval(interval);
        unlockIntervals.delete(channelId);
    }
}

function cleanupGuild(guild) {
    for (const channel of guild.channels.cache.values()) {
        cleanupChannel(channel.id);
    }
}

module.exports = {
    name: 'messageCreate',
    async execute(msg, client) {
        if (!msg.guild) return;
        const toggleableFeatures = await loadToggleableFeatures(msg.guild.id);
        const blacklistedChannels = await loadBlacklistedChannels(msg.guild.id);

        if (
            !msg.channel ||
            (toggleableFeatures.bwlist && blacklistedChannels.includes(msg.channel.id)) || // Blacklist mode and this channel is listed, return
            (!toggleableFeatures.bwlist && !blacklistedChannels.includes(msg.channel.id)) // Whitelist mode and this channel is not listed, return
        ) return;

        const prefix = await getPrefixForServer(msg.guild.id);
        const eventList = await getEventList();
        const customList = await getCustomList(msg.guild.id);

        const lines = msg.content.split('\n');
        let islocked = false;
        const hasPing = (keyword) =>
            lines.some(line => line.toLowerCase().includes(keyword.toLowerCase())
                && (toggleableFeatures.lockAfk || /<@\d+>/.test(line)));

        const timeSinceMessage = Date.now() - msg.createdTimestamp;
        if (timeSinceMessage > 30 * 1000) {
            // console.warn(`(AutoLock) Skipped, outdated message (${timeSinceMessage}ms old): ${msg.content}`);
            return;
        }

        if ([Pname, P2a, P2a_P, hat, Seal].includes(msg.author.id) &&
            msg.channel.permissionsFor(client.user).has(PermissionFlagsBits.SendMessages) &&
            (
                (toggleableFeatures.includeShinyHuntPings && hasPing('shiny hunt pings:')) ||
                (toggleableFeatures.includeCollectionPings && hasPing('collection pings:')) ||
                (toggleableFeatures.includeQuestPings && (hasPing('quest pings:') || hasPing('Quest Pings (Regional):'))) ||
                (toggleableFeatures.includeTypePings && (hasPing('type pings:') || hasPing('Quest Pings (Types):'))) ||
                (toggleableFeatures.includeRarePings && msg.content.toLowerCase().includes('rare ping:')) ||
                (toggleableFeatures.includeRegionalPings && msg.content.toLowerCase().includes('regional ping:')) ||
                (toggleableFeatures.includeEventPings
                    && msg.author.id !== Seal
                    && eventList.some(mon => msg.content.toLowerCase().includes(mon.toLowerCase()))
                    && ((msg.content.includes(':') && msg.content.includes('%')) || msg.content.includes('##') || (msg.content.includes(':') && msg.content.includes('‣')))) ||
                (toggleableFeatures.includeCustomLocks
                    && msg.author.id !== Seal
                    && customList.some(mon => msg.content.toLowerCase().includes(mon.toLowerCase()))
                    && ((msg.content.includes(':') && msg.content.includes('%')) || msg.content.includes('##') || (msg.content.includes(':') && msg.content.includes('‣'))))
            )
        ) {
            const now = Date.now();
            const cooldownUntil = lockCooldowns.get(msg.channel.id) || 0;
            if (now < cooldownUntil) return;

            lockCooldowns.set(msg.channel.id, now + CHANNEL_COOLDOWN_MS);
            errorCooldowns.set(msg.channel.id, now + CHANNEL_COOLDOWN_MS);
            setTimeout(() => {
                lockCooldowns.delete(msg.channel.id);
                errorCooldowns.delete(msg.channel.id);
            }, CHANNEL_COOLDOWN_MS);

            if (!msg.channel.permissionsFor(client.user).has(PermissionFlagsBits.ManageRoles)) {
                return msg.channel.send('⚠️ Error: I don\'t have the `Manage Roles` permission to lock this channel.');
            }

            try {
                const delaySeconds = await getDelay(msg.guild.id);
                const timerMinutes = await getTimer(msg.guild.id);

                let warningMessage = null;
                let shouldCancel = false;

                if (delaySeconds > 0) {
                    const lockTime = Math.floor(Date.now() / 1000) + delaySeconds;
                    warningMessage = await msg.channel.send(`⏳ This channel will be locked <t:${lockTime}:R>`);

                    const filter = m =>
                        (m.author.id === P2 && m.content.startsWith("Congratulations")) ||
                        (
                            !m.reference &&
                            !m.author.bot &&
                            new RegExp(`^<@!?${P2}>\\s+(c|catch)\\b`, 'i').test(m.content)
                        ) ||
                        (
                            m.content.startsWith(prefix) &&
                            ["u", "ul", "unlock"].includes(
                                m.content.slice(prefix.length).trim().split(/\s+/)[0].toLowerCase()
                            ) &&
                            !toggleableFeatures.adminMode
                        );

                    const collector = msg.channel.createMessageCollector({
                        filter,
                        time: delaySeconds * 1000
                    });
                    collector.on('collect', async () => {
                        shouldCancel = true;
                        collector.stop();
                        if (warningMessage) {
                            await warningMessage.edit(`⌛ This channel will be locked i- cancelled.`)
                                .catch(error => console.error('(AutoLock) Error editing message to cancel:', error));
                        }
                    });

                    const checkInterval = 1000;
                    for (let i = 0; i < delaySeconds; i++) {
                        await new Promise(resolve => setTimeout(resolve, checkInterval));
                        if (shouldCancel) return;
                        const targetMember = await msg.guild.members.fetch(P2);
                        const currentOverwrite = msg.channel.permissionOverwrites.cache.get(targetMember.id);
                        if (currentOverwrite && (currentOverwrite.deny.has(PermissionFlagsBits.ViewChannel) ||
                            currentOverwrite.deny.has(PermissionFlagsBits.SendMessages))) {
                            try { await warningMessage.delete(); } catch { }
                            warningMessage = null;
                            return;
                        }
                    }
                    if (shouldCancel) return;
                }

                const channel = msg.channel;
                const targetMember = await msg.guild.members.fetch(P2);
                let overwrite = channel.permissionOverwrites.cache.get(targetMember.id);

                if (overwrite && overwrite.deny.has(PermissionFlagsBits.ViewChannel)) {
                    if (warningMessage) await warningMessage.edit(`This channel is already locked.`);
                    return;
                }

                if (overwrite) {
                    await channel.permissionOverwrites.edit(targetMember.id, { ViewChannel: false, SendMessages: false });
                } else {
                    await channel.permissionOverwrites.create(targetMember.id, { ViewChannel: false, SendMessages: false });
                }
                islocked = true;

                let lockContent = '';
                const roleId = await getlulRoleId(msg.guild.id);

                if (timerMinutes > 0) {
                    const currentTime = Math.floor(Date.now() / 1000);
                    const unlockTime = currentTime + (timerMinutes * 60);
                    await removeActiveLock(msg.guild.id, client.user.id, msg.channel.id);
                    await saveActiveLock(msg.guild.id, msg.channel.id, client.user.id, currentTime, unlockTime);
                    if (toggleableFeatures.adminMode) {
                        lockContent = `This channel has been locked. Ask an admin ${roleId && roleId !== '0' ? `or someone with the <@&${roleId}> role ` : ""}to unlock this channel.\n-# ⏳ Automatically Unlocks <t:${unlockTime}:R>`;
                    } else {
                        lockContent = `This channel has been locked. Click on 🔓 or type \`${prefix}unlock\` to unlock.\n-# ⏳ Automatically Unlocks <t:${unlockTime}:R>`;
                    }
                } else {
                    if (toggleableFeatures.adminMode) {
                        lockContent = `This channel has been locked. Ask an admin ${roleId && roleId !== '0' ? `or someone with the <@&${roleId}> role ` : ""}to unlock this channel.`;
                    } else {
                        lockContent = `This channel has been locked. Click on 🔓 or type \`${prefix}unlock\` to unlock!`;
                    }
                }

                let lockMessage;
                if (warningMessage) {
                    if (!toggleableFeatures.adminMode) {
                        const row = new ActionRowBuilder().addComponents(
                            new ButtonBuilder()
                                .setCustomId('unlock')
                                .setEmoji('🔓')
                                .setStyle(ButtonStyle.Secondary)
                        );
                        await warningMessage.edit({ content: lockContent, components: [row], allowedMentions: { roles: [] } });
                    } else {
                        await warningMessage.edit({ content: lockContent, allowedMentions: { roles: [] } });
                    }
                    lockMessage = warningMessage;
                } else {
                    if (!toggleableFeatures.adminMode) {
                        const row = new ActionRowBuilder().addComponents(
                            new ButtonBuilder()
                                .setCustomId('unlock')
                                .setEmoji('🔓')
                                .setStyle(ButtonStyle.Secondary)
                        );
                        lockMessage = await msg.channel.send({ content: lockContent, components: [row], allowedMentions: { roles: [] } });
                    } else {
                        lockMessage = await msg.channel.send({ content: lockContent, allowedMentions: { roles: [] } });
                    }
                }

                if (timerMinutes > 0) {
                    await startUnlockCheck(msg.guild, client.user.id, msg.channel.id, timerMinutes);
                }

            } catch (error) {
                console.error('(AutoLock) Error in lock command:', error);
                return msg.channel.send('⚠️ Hmm, something prevented me from locking this channel.\n Try giving me the `Manage Permissions` permission.\n-# If the problem persists, please report the issue!').catch(error => console.error('(AutoLock) Error sending lock error message:', error));
            }
        }

        const shouldIgnorePing = (keyword) =>
            lines.some(line =>
                line.toLowerCase().includes(keyword.toLowerCase()) &&
                (!toggleableFeatures.lockAfk && !/<@\d+>/.test(line))
            );

        if ([Pname, P2a, P2a_P, hat, Seal].includes(msg.author.id) && !islocked &&
            msg.channel.permissionsFor(client.user).has(PermissionFlagsBits.SendMessages) &&
            (
                (toggleableFeatures.includeShinyHuntPings && shouldIgnorePing('shiny hunt pings:')) ||
                (toggleableFeatures.includeCollectionPings && shouldIgnorePing('collection pings:')) ||
                (toggleableFeatures.includeQuestPings && shouldIgnorePing('quest pings:')) ||
                (toggleableFeatures.includeTypePings && shouldIgnorePing('type pings:'))
            )
        ) {
            const now = Date.now();
            const cooldownUntil = errorCooldowns.get(msg.channel.id) || 0;
            if (now < cooldownUntil) return;
            errorCooldowns.set(msg.channel.id, now + CHANNEL_COOLDOWN_MS);
            setTimeout(() => errorCooldowns.delete(msg.channel.id), CHANNEL_COOLDOWN_MS);

            const afkMessage = await msg.channel.send(
                `All mentioned users are AFK, channel will not be locked.`
            );

            const filter = m =>
                m.author.id === client.user.id &&
                m.content &&
                (m.content.includes("This channel will be locked") ||
                    m.content.includes("This channel has been locked."));

            const collector = msg.channel.createMessageCollector({ filter, time: 7500, max: 1 });
            collector.on("collect", async () => {
                try { await afkMessage.delete(); } catch { }
            });
        }
    },

    onChannelDelete(channel) {
        cleanupChannel(channel.id);
    },
    onGuildDelete(guild) {
        cleanupGuild(guild);
    }
};

const MAX_RETRIES = 5;

async function startUnlockCheck(guild, clientUserId, channelId, timerMinutes) {
    // Avoid duplicate intervals
    if (unlockIntervals.has(channelId)) return;

    let consecutiveErrors = 0;

    const interval = setInterval(async () => {
        const cleanup = () => {
            clearInterval(interval);
            unlockIntervals.delete(channelId);
        };

        try {
            const channel = guild.channels.cache.get(channelId);
            if (!channel) return cleanup();

            const activeLock = await getActiveLock(guild.id, clientUserId, channelId);
            if (!activeLock) return cleanup();

            const now = Math.floor(Date.now() / 1000);
            if (now < activeLock.unlockTime) return;

            const targetMember = await guild.members.fetch(P2).catch(() => null);
            if (!targetMember) {
                await removeActiveLock(guild.id, clientUserId, channelId);
                return cleanup();
            }

            const currentOverwrite = channel.permissionOverwrites.cache.get(targetMember.id);

            // If already unlocked manually
            if (
                !currentOverwrite ||
                (!currentOverwrite.deny.has(PermissionFlagsBits.ViewChannel) &&
                    !currentOverwrite.deny.has(PermissionFlagsBits.SendMessages))
            ) {
                await removeActiveLock(guild.id, clientUserId, channelId);
                return cleanup();
            }

            // Auto-unlock
            await channel.permissionOverwrites.edit(targetMember.id, {
                ViewChannel: true,
                SendMessages: true
            });

            await channel.send(`⌛ This channel has been automatically unlocked after ${timerMinutes} minutes.`);
            await removeActiveLock(guild.id, clientUserId, channelId);

            // FIX: reset error counter on success, then cleanup normally
            consecutiveErrors = 0;
            return cleanup();

        } catch (err) {
            console.error('(AutoUnlock) Error in auto-unlock check:', err);
            consecutiveErrors++;

            // FIX: bail out after too many consecutive errors to avoid infinite resource burn
            if (consecutiveErrors >= MAX_RETRIES) {
                console.error(`(AutoUnlock) Giving up on channel ${channelId} after ${MAX_RETRIES} consecutive errors.`);
                return cleanup();
            }
        }
    }, 180 * 1000); // Check every 3 min

    unlockIntervals.set(channelId, interval);
}
