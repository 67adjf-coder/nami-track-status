const {
    Client,
    GatewayIntentBits,
    MessageFlags,
    SlashCommandBuilder,
    REST,
    Routes,
    EmbedBuilder,
    ModalBuilder,
    TextInputBuilder,
    TextInputStyle,
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    StringSelectMenuBuilder,
    Events
} = require('discord.js');
const { MongoClient, ServerApiVersion } = require('mongodb');
const cron = require('node-cron');
const express = require('express');
require('dotenv').config();

// -------------------------------------------------------------
// 1. HTTP WEB SERVER FOR RENDER HEALTH CHECKS
// -------------------------------------------------------------
const app = express();
const PORT = process.env.PORT || 10000;

app.get('/', (req, res) => {
    res.status(200).send({ status: 'ok', message: 'Discord Shop Bot Web Service is live!' });
});

app.listen(PORT, '0.0.0.0', () => {
    console.log(`Web server listening on port ${PORT}`);
});

// -------------------------------------------------------------
// 2. MONGODB ATLAS DATABASE SETUP & HELPERS
// -------------------------------------------------------------
const uri = process.env.MONGODB_URI;
if (!uri) {
    console.error('CRITICAL ERROR: MONGODB_URI environment variable is missing!');
}

const mongoClient = new MongoClient(uri || '', {
    serverApi: {
        version: ServerApiVersion.v1,
        strict: true,
        deprecationErrors: true,
    },
    serverSelectionTimeoutMS: 10000,
});

let isConnected = false;
let dbInstance = null;
let pointsCollection = null;
let shopBalCollection = null;

async function getCollections() {
    if (!uri) {
        throw new Error('MONGODB_URI environment variable is missing');
    }

    if (isConnected && pointsCollection && shopBalCollection && dbInstance) {
        try {
            await dbInstance.command({ ping: 1 });
            return { pointsCollection, shopBalCollection };
        } catch {
            isConnected = false;
        }
    }

    try {
        await mongoClient.connect();
        isConnected = true;
        dbInstance = mongoClient.db('coastal_cart');
        pointsCollection = dbInstance.collection('user_points');
        shopBalCollection = dbInstance.collection('shop_balance');
        console.log('Connected successfully to MongoDB Atlas!');
        return { pointsCollection, shopBalCollection };
    } catch (err) {
        console.error('MongoDB connection error:', err);
        isConnected = false;
        dbInstance = null;
        pointsCollection = null;
        shopBalCollection = null;
        throw new Error('Database not connected');
    }
}

async function getUserPoints(userId) {
    const { pointsCollection } = await getCollections();
    const user = await pointsCollection.findOne({ user_id: userId });
    return user ? Number(user.points) || 0 : 0;
}

async function setPoints(userId, amount) {
    const { pointsCollection } = await getCollections();
    const newTotal = Math.max(0, Math.floor(Number(amount) || 0));
    await pointsCollection.updateOne(
        { user_id: userId },
        { $set: { user_id: userId, points: newTotal } },
        { upsert: true }
    );
    return newTotal;
}

async function addPoints(userId, amount) {
    const current = await getUserPoints(userId);
    return setPoints(userId, current + Number(amount));
}

async function resetUserPoints(userId) {
    const { pointsCollection } = await getCollections();
    await pointsCollection.deleteOne({ user_id: userId });
}

async function resetAllPoints() {
    const { pointsCollection } = await getCollections();
    const result = await pointsCollection.deleteMany({});
    return result.deletedCount || 0;
}

async function getTopPoints(limit = 10) {
    const { pointsCollection } = await getCollections();
    return await pointsCollection.find({})
        .sort({ points: -1, _id: 1 })
        .limit(limit)
        .toArray();
}

async function getShopBalance(userId) {
    const { shopBalCollection } = await getCollections();
    const doc = await shopBalCollection.findOne({ user_id: userId });
    return doc ? Number(doc.balance) || 0 : 0;
}

async function setShopBalance(userId, amount) {
    const { shopBalCollection } = await getCollections();
    const nextBalance = Math.max(0, Number(amount) || 0);
    await shopBalCollection.updateOne(
        { user_id: userId },
        { $set: { user_id: userId, balance: nextBalance } },
        { upsert: true }
    );
    return nextBalance;
}

async function adjustShopBalance(userId, delta) {
    const current = await getShopBalance(userId);
    const nextBalance = await setShopBalance(userId, current + Number(delta));
    return { previous: current, current: nextBalance };
}

// -------------------------------------------------------------
// 3. CONSTANTS & SHARED UTILITIES
// -------------------------------------------------------------
const PASTEL_BLUE = 0xAEC6CF;
const RS_ROLE_ID = '1522171090888163328';
const STAFF_ROLE_ID = '1533372358755221566';
const TARGET_CHANNEL_ID = '1555770267706466364';
const LOG_CHANNEL_ID = '1559515311034601512';
const WARNING_CHANNEL_ID = '1567889773413269546';
const WARN_ROLE_ID = '1557329338943283240';

const SHOP_BALANCE_ITEMS = [
    { label: 'discord items', value: 'discord items' },
    { label: 'game creds', value: 'game creds' },
    { label: 'robux', value: 'robux' },
    { label: 'premium subs', value: 'premium subs' },
    { label: 'commies', value: 'commies' },
];

function getGMT8Timestamp() {
    return new Date().toLocaleString('en-US', {
        timeZone: 'Asia/Singapore',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: true
    }) + ' (GMT+8)';
}

function hasStaffRole(interaction) {
    return Boolean(interaction.member?.roles?.cache?.has(STAFF_ROLE_ID));
}

function hasRsOrStaffRole(interaction) {
    const roles = interaction.member?.roles?.cache;
    return Boolean(roles?.has(RS_ROLE_ID) || roles?.has(STAFF_ROLE_ID));
}

function formatPeso(amount) {
    const num = Number(amount) || 0;
    return Number.isInteger(num)
        ? num.toLocaleString('en-US')
        : num.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatVouchLink(vouchLinkText) {
    const trimmed = (vouchLinkText || '').trim();
    if (!trimmed || trimmed.toLowerCase() === 'none') {
        return { hasVouch: false, formatted: 'none' };
    }
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
            return { hasVouch: true, formatted: `[vouched](${parsed.toString()})` };
        }
    } catch {
        // Fall back to plain text if not a valid URL
    }
    return { hasVouch: true, formatted: trimmed };
}

function buildShopBalanceEmbed(balance, selectedItem = null, targetUserId = null) {
    const lines = [
        '_ _',
        targetUserId ? `\` user \` : <@${targetUserId}>` : null,
        `\` balance \` : ₱ ${formatPeso(balance)}`
    ].filter(Boolean);

    if (selectedItem) {
        lines.push(`\` item(s) \` : ${selectedItem}`);
    }

    return new EmbedBuilder()
        .setColor(PASTEL_BLUE)
        .setDescription(lines.join('\n'))
        .setFooter({ text: getGMT8Timestamp() });
}

async function sendLogEmbed(client, description) {
    if (!LOG_CHANNEL_ID) return;
    const channel = await client.channels.fetch(LOG_CHANNEL_ID).catch(() => null);
    if (!channel || !channel.isTextBased()) return;

    const embed = new EmbedBuilder()
        .setColor(PASTEL_BLUE)
        .setDescription(description)
        .setFooter({ text: getGMT8Timestamp() });

    await channel.send({ embeds: [embed] }).catch(() => null);
}

// -------------------------------------------------------------
// 4. COMMAND DEFINITIONS & HANDLERS (ORGANIZED PER COMMAND)
// -------------------------------------------------------------

// --- /incentives ---
const incentivesCommand = {
    data: new SlashCommandBuilder()
        .setName('incentives')
        .setDescription('Log an incentive point entry'),

    calculatePoints(priceText, vouchLinkText) {
        const match = (priceText || '').replace(/,/g, '').match(/\d+(\.\d+)?/);
        const price = match ? parseFloat(match[0]) : 0;

        let basePoints = 0;
        if (price >= 0 && price <= 51) basePoints = 1;
        else if (price >= 52 && price <= 199) basePoints = 2;
        else if (price >= 200 && price <= 299) basePoints = 5;
        else if (price >= 300 && price <= 458) basePoints = 8;
        else if (price >= 459) basePoints = 10;

        const { hasVouch } = formatVouchLink(vouchLinkText);
        const totalAdded = basePoints + (hasVouch ? 1 : 0);

        return { totalAdded, hasVouch };
    },

    async execute(interaction) {
        if (!hasRsOrStaffRole(interaction)) {
            return interaction.reply({
                content: 'You do not have permission to use this command.',
                flags: MessageFlags.Ephemeral
            });
        }

        const modal = new ModalBuilder()
            .setCustomId('incentives_modal')
            .setTitle('Incentives Entry');

        const itemInput = new TextInputBuilder()
            .setCustomId('item_bought')
            .setLabel('1. Item bought')
            .setStyle(TextInputStyle.Short)
            .setRequired(true);

        const priceInput = new TextInputBuilder()
            .setCustomId('price_paid')
            .setLabel('2. Price paid (e.g. ₱200)')
            .setStyle(TextInputStyle.Short)
            .setRequired(true);

        const vouchInput = new TextInputBuilder()
            .setCustomId('vouch_link')
            .setLabel('3. Vouch link (leave blank if none)')
            .setStyle(TextInputStyle.Short)
            .setRequired(false);

        modal.addComponents(
            new ActionRowBuilder().addComponents(itemInput),
            new ActionRowBuilder().addComponents(priceInput),
            new ActionRowBuilder().addComponents(vouchInput)
        );

        await interaction.showModal(modal);
    },

    async handleModal(interaction) {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });

        const itemBought = interaction.fields.getTextInputValue('item_bought').trim();
        const pricePaid = interaction.fields.getTextInputValue('price_paid').trim();
        const vouchLink = interaction.fields.getTextInputValue('vouch_link').trim();

        const { totalAdded } = incentivesCommand.calculatePoints(pricePaid, vouchLink);
        const { formatted: vouchFormatted } = formatVouchLink(vouchLink);
        const newTotalPoints = await addPoints(interaction.user.id, totalAdded);

        const embedDescription =
`_ _
            \` 、 \`     **reseller   points**
~~                                                             ~~
⌒⌒    ${interaction.user}    <:hearty:1554781762813558804> ${itemBought}
⌒⌒    ${pricePaid}  <:hearty:1554781762813558804> ${vouchFormatted}
<:zz_blueheart3:1555584821529546752>    \` current pts \`     ꐚ     __**${newTotalPoints}**__
~~                                                             ~~`;

        const embed = new EmbedBuilder()
            .setColor(PASTEL_BLUE)
            .setDescription(embedDescription)
            .setFooter({ text: getGMT8Timestamp() });

        const targetChannel = await interaction.client.channels.fetch(TARGET_CHANNEL_ID).catch(() => null);
        if (targetChannel && targetChannel.isTextBased()) {
            await targetChannel.send({ embeds: [embed] });
            await sendLogEmbed(
                interaction.client,
                `\` incentive \` : ${interaction.user} logged **+${totalAdded}** pts (total: **${newTotalPoints}**) for **${itemBought}** (${pricePaid})`
            );
            await interaction.editReply({
                content: `Incentives logged (**+${totalAdded}** pts) in <#${TARGET_CHANNEL_ID}>!`
            });
        } else {
            await interaction.editReply({
                content: `Points updated (**+${totalAdded}** pts), but target channel <#${TARGET_CHANNEL_ID}> was not found.`
            });
        }
    }
};

// --- /track-points ---
const trackPointsCommand = {
    data: new SlashCommandBuilder()
        .setName('track-points')
        .setDescription('Check total points for a specific user')
        .addUserOption(option =>
            option.setName('user')
                .setDescription('The user whose points you want to check')
                .setRequired(true)
        ),

    async execute(interaction) {
        if (!hasRsOrStaffRole(interaction)) {
            return interaction.reply({
                content: 'You do not have permission to use this command.',
                flags: MessageFlags.Ephemeral
            });
        }

        await interaction.deferReply();
        const targetUser = interaction.options.getUser('user', true);
        const totalPoints = await getUserPoints(targetUser.id);

        const description =
`_ _
\` user \` : ${targetUser}
> currently has    :
ꐚ      **${totalPoints}** points
_ _`;

        const embed = new EmbedBuilder()
            .setColor(PASTEL_BLUE)
            .setDescription(description)
            .setFooter({ text: getGMT8Timestamp() });

        await interaction.editReply({ embeds: [embed] });
    }
};

// --- /points-rank ---
const pointsRankCommand = {
    data: new SlashCommandBuilder()
        .setName('points-rank')
        .setDescription('View the top points leaderboard'),

    async execute(interaction) {
        if (!hasRsOrStaffRole(interaction)) {
            return interaction.reply({
                content: 'You do not have permission to use this command.',
                flags: MessageFlags.Ephemeral
            });
        }

        await interaction.deferReply();
        const topUsers = await getTopPoints(10);
        if (topUsers.length === 0) {
            return interaction.editReply({
                content: 'No user points found in the database yet. Log some points using `/incentives` first!'
            });
        }

        const medals = ['🥇', '🥈', '🥉'];
        const formattedRanks = topUsers.map((row, index) => {
            const rankNum = index + 1;
            const badge = medals[index] || `\` ⌗ ${rankNum} \``;
            const pts = Number(row.points) || 0;
            return `${badge}  : <@${row.user_id}>\n-# <:dd_03:1556525798972981298>  with **${pts}** pts`;
        }).join('\n\n');

        const description =
`_ _
> <:links:1555857271446310923>    \` incentives rank \`

${formattedRanks}`.slice(0, 4096);

        const embed = new EmbedBuilder()
            .setColor(PASTEL_BLUE)
            .setDescription(description)
            .setFooter({ text: getGMT8Timestamp() });

        await interaction.editReply({ embeds: [embed] });
    }
};

// --- /status ---
const statusCommand = {
    OPEN_LAYOUT: `_ _
#         [𝓒oastal  𝓒art](https://.gg/coastalcart) : ( open ) ༄
-# _ _    <@&1533372358755221566>    will be here to assist you !
~~                                                                              ~~
               <@&1507222001972940861>    𝓢hop     𝓔ssentials    :

         <:hearty:1554781762813558804>    kindly read our shop [rules](https://discord.com/channels/1507214174084927498/1507219714131365898) always
         <:hearty:1554781762813558804>    always __ask__ before creating a ticket
         <:hearty:1554781762813558804>    always vouch your items for warranty!
         <:hearty:1554781762813558804>    rude & rush buyers will not be entertained
~~                                                                              ~~
          <:zz_blueheart3:1555584821529546752>    **[ticket booth](https://discord.com/channels/1507214174084927498/1507271610837762170) **    ꕀ    to purchase
          <:zz_blueheart3:1555584821529546752>    ** [vouch items](https://discord.com/channels/1507214174084927498/1507271897962778706)**    ꕀ    for warranty
_ _`,

    CLOSED_LAYOUT: `_ _
#      [𝓒oastal  𝓒art](https://.gg/coastalcart) : ( closed ) ༄
-# _ _    <@&1533372358755221566>    will serve you tomorrow !
~~                                                                              ~~
                 <@&1507222001972940861>    𝓢hop     𝓔ssentials    :

         <:hearty:1554781762813558804>    kindly read our shop [rules](https://discord.com/channels/1507214174084927498/1507219714131365898) always
         <:hearty:1554781762813558804>    always __ask__ before creating a ticket
         <:hearty:1554781762813558804>    always vouch your items for warranty!
         <:hearty:1554781762813558804>    rude & rush buyers will not be entertained
~~                                                                              ~~
          <:zz_blueheart3:1555584821529546752>    **[ticket booth](https://discord.com/channels/1507214174084927498/1507271610837762170) **    ꕀ    to purchase
          <:zz_blueheart3:1555584821529546752>    ** [vouch items](https://discord.com/channels/1507214174084927498/1507271897962778706)**    ꕀ    for warranty
_ _`,

    data: new SlashCommandBuilder()
        .setName('status')
        .setDescription('Set shop status to open or closed')
        .addStringOption(option =>
            option.setName('state')
                .setDescription('Select shop status')
                .setRequired(true)
                .addChoices(
                    { name: 'open', value: 'open' },
                    { name: 'closed', value: 'closed' }
                )
        ),

    async execute(interaction) {
        if (!hasStaffRole(interaction)) {
            return interaction.reply({
                content: 'You do not have permission to use this command.',
                flags: MessageFlags.Ephemeral
            });
        }

        const state = interaction.options.getString('state', true);
        const selectedLayout = state === 'open' ? statusCommand.OPEN_LAYOUT : statusCommand.CLOSED_LAYOUT;

        await interaction.reply({
            content: `Status set to **${state}**!`,
            flags: MessageFlags.Ephemeral
        });
        await interaction.channel?.send({ content: selectedLayout });
    }
};

// --- /say ---
const sayCommand = {
    data: new SlashCommandBuilder()
        .setName('say')
        .setDescription('Send a custom pastel blue message')
        .addStringOption(opt =>
            opt.setName('message')
                .setDescription('Type the text/announcement you want the bot to send')
                .setRequired(true)
        ),

    async execute(interaction) {
        if (!hasStaffRole(interaction)) {
            return interaction.reply({
                content: 'You do not have permission to use this command.',
                flags: MessageFlags.Ephemeral
            });
        }

        const userMessage = interaction.options.getString('message', true);
        const mentions = userMessage.match(/<@&?\d+>|@everyone|@here/g);
        const contentPing = mentions ? mentions.join(' ') : null;

        const embed = new EmbedBuilder()
            .setColor(PASTEL_BLUE)
            .setDescription(userMessage);

        await interaction.reply({
            content: 'Message sent successfully!',
            flags: MessageFlags.Ephemeral
        });
        await interaction.channel?.send({
            content: contentPing,
            embeds: [embed],
            allowedMentions: { parse: ['roles', 'users', 'everyone'] }
        });
    }
};

// --- /reset-points ---
const resetPointsCommand = {
    data: new SlashCommandBuilder()
        .setName('reset-points')
        .setDescription('Reset reseller points for a user or everyone')
        .addStringOption(option =>
            option.setName('target')
                .setDescription('Select whether to reset everyone or a single user')
                .setRequired(true)
                .addChoices(
                    { name: 'All Users', value: 'all' },
                    { name: 'Specific User', value: 'user' }
                )
        )
        .addUserOption(option =>
            option.setName('user')
                .setDescription('The user to reset (required if target is "Specific User")')
                .setRequired(false)
        ),

    async execute(interaction) {
        if (!hasStaffRole(interaction)) {
            return interaction.reply({
                content: 'You do not have permission to use this command.',
                flags: MessageFlags.Ephemeral
            });
        }

        const targetType = interaction.options.getString('target', true);
        const targetUser = interaction.options.getUser('user');

        if (targetType === 'user' && !targetUser) {
            return interaction.reply({
                content: 'Please specify a user when selecting "Specific User".',
                flags: MessageFlags.Ephemeral
            });
        }

        if (targetType === 'all') {
            const row = new ActionRowBuilder().addComponents(
                new ButtonBuilder()
                    .setCustomId(`reset_points_confirm_all:${interaction.user.id}`)
                    .setLabel('Confirm Reset All')
                    .setStyle(ButtonStyle.Danger),
                new ButtonBuilder()
                    .setCustomId(`reset_points_cancel:${interaction.user.id}`)
                    .setLabel('Cancel')
                    .setStyle(ButtonStyle.Secondary)
            );

            return interaction.reply({
                content: 'Are you sure you want to reset **ALL** reseller points to `0`?',
                components: [row],
                flags: MessageFlags.Ephemeral
            });
        }

        await interaction.deferReply();
        await resetUserPoints(targetUser.id);

        await sendLogEmbed(
            interaction.client,
            `\` reset-points \` : ${interaction.user} reset points for ${targetUser}`
        );

        const embed = new EmbedBuilder()
            .setColor(PASTEL_BLUE)
            .setDescription(`\` success \` : Points for ${targetUser} have been reset to **0**.`)
            .setFooter({ text: getGMT8Timestamp() });

        return interaction.editReply({ embeds: [embed] });
    },

    async handleButton(interaction) {
        const [action, requesterId] = interaction.customId.split(':');
        if (interaction.user.id !== requesterId) {
            return interaction.reply({
                content: 'Only the staff member who ran `/reset-points` can confirm this.',
                flags: MessageFlags.Ephemeral
            });
        }

        if (action === 'reset_points_cancel') {
            return interaction.update({
                content: 'Reset cancelled.',
                components: []
            });
        }

        if (action === 'reset_points_confirm_all') {
            const deletedCount = await resetAllPoints();
            await sendLogEmbed(
                interaction.client,
                `\` reset-points \` : ${interaction.user} reset **ALL** points (${deletedCount} records deleted)`
            );
            return interaction.update({
                content: `All reseller points have been reset to **0** (${deletedCount} records cleared).`,
                components: []
            });
        }
    }
};

// --- /edit-points ---
const editPointsCommand = {
    data: new SlashCommandBuilder()
        .setName('edit-points')
        .setDescription('Add or remove points from a user (Staff only)')
        .addStringOption(option =>
            option.setName('action')
                .setDescription('Choose whether to add or remove points')
                .setRequired(true)
                .addChoices(
                    { name: 'Add', value: 'add' },
                    { name: 'Remove', value: 'remove' }
                )
        )
        .addUserOption(option =>
            option.setName('user')
                .setDescription('The target user')
                .setRequired(true)
        )
        .addIntegerOption(option =>
            option.setName('amount')
                .setDescription('The number of points')
                .setRequired(true)
                .setMinValue(1)
        ),

    async execute(interaction) {
        if (!hasStaffRole(interaction)) {
            return interaction.reply({
                content: 'You do not have permission to use this command.',
                flags: MessageFlags.Ephemeral
            });
        }

        const action = interaction.options.getString('action', true);
        const targetUser = interaction.options.getUser('user', true);
        const amount = interaction.options.getInteger('amount', true);

        await interaction.deferReply();
        const currentPoints = await getUserPoints(targetUser.id);
        const nextTotal = action === 'add'
            ? await setPoints(targetUser.id, currentPoints + amount)
            : await setPoints(targetUser.id, currentPoints - amount);

        const actionText = action === 'add' ? `added **${amount}** to` : `removed **${amount}** from`;

        await sendLogEmbed(
            interaction.client,
            `\` edit-points \` : ${interaction.user} ${action}ed **${amount}** pts for ${targetUser} (total: **${nextTotal}**)`
        );

        const embed = new EmbedBuilder()
            .setColor(PASTEL_BLUE)
            .setDescription(`\` success \` : Successfully ${actionText} ${targetUser}.\n> New total: **${nextTotal}** points`)
            .setFooter({ text: getGMT8Timestamp() });

        await interaction.editReply({ embeds: [embed] });
    }
};

// --- /warning ---
const warningCommand = {
    data: new SlashCommandBuilder()
        .setName('warning')
        .setDescription('Warn a user, add the warning role, DM them, and log to the warning channel')
        .addUserOption(option =>
            option.setName('user')
                .setDescription('The user to warn')
                .setRequired(true)
        )
        .addIntegerOption(option =>
            option.setName('warns')
                .setDescription('Number of warns')
                .setRequired(true)
                .setMinValue(1)
        )
        .addStringOption(option =>
            option.setName('reason')
                .setDescription('Reason for the warning')
                .setRequired(true)
        ),

    buildEmbed(targetUser, warns, reason) {
        const description = [
            '_ _',
            '      <:coastal_sorry:1584544629900968027>  ** you gained a warning! **',
            `      \` user   \`   ${targetUser}`,
            `      \` warns  \`   ${warns}`,
            `      \` reason \`   ${reason}`,
            '_ _',
            '-# _ _   3+ warnings, pay **₱2** to remove role',
            '_ _'
        ].join('\n');

        return new EmbedBuilder()
            .setColor(PASTEL_BLUE)
            .setDescription(description)
            .setFooter({ text: getGMT8Timestamp() });
    },

    async execute(interaction) {
        if (!hasStaffRole(interaction)) {
            return interaction.reply({
                content: 'You do not have permission to use this command.',
                flags: MessageFlags.Ephemeral
            });
        }

        const targetUser = interaction.options.getUser('user', true);
        const warns = interaction.options.getInteger('warns', true);
        const reason = interaction.options.getString('reason', true);

        await interaction.deferReply({ flags: MessageFlags.Ephemeral });

        const embed = warningCommand.buildEmbed(targetUser, warns, reason);
        const statusNotes = [];

        try {
            const member = await interaction.guild.members.fetch(targetUser.id);
            await member.roles.add(WARN_ROLE_ID, `Warning (${warns}x): ${reason}`);
            statusNotes.push(`Role <@&${WARN_ROLE_ID}> added.`);
        } catch (err) {
            console.error('Failed to add warning role:', err);
            statusNotes.push('Could not add role (check bot role hierarchy / Manage Roles).');
        }

        try {
            const warnChannel = await interaction.client.channels.fetch(WARNING_CHANNEL_ID);
            if (!warnChannel || !warnChannel.isTextBased()) {
                throw new Error('Warning channel not found or not text-based.');
            }
            await warnChannel.send({
                content: `${targetUser}`,
                embeds: [embed],
                allowedMentions: { users: [targetUser.id] }
            });
            statusNotes.push(`Sent to <#${WARNING_CHANNEL_ID}>.`);
        } catch (err) {
            console.error('Failed to send warning to channel:', err);
            statusNotes.push('Failed to send embed to warning channel.');
        }

        try {
            await targetUser.send({ embeds: [embed] });
            statusNotes.push('DM sent.');
        } catch (err) {
            console.error('Failed to DM warned user:', err);
            statusNotes.push('Could not DM user (DMs may be disabled).');
        }

        await interaction.editReply({
            content: `Warning issued to ${targetUser}.\n• ${statusNotes.join('\n• ')}`
        });
    }
};

// --- /shop-bal ---
const shopBalCommand = {
    data: new SlashCommandBuilder()
        .setName('shop-bal')
        .setDescription("View a user's shop balance and manage how it is used")
        .addUserOption(option =>
            option.setName('user')
                .setDescription('User whose shop balance to view (defaults to you)')
                .setRequired(false)
        ),

    async execute(interaction) {
        if (!hasRsOrStaffRole(interaction)) {
            return interaction.reply({
                content: 'You do not have permission to use this command.',
                flags: MessageFlags.Ephemeral
            });
        }

        await interaction.deferReply();
        const targetUser = interaction.options.getUser('user') || interaction.user;
        const balance = await getShopBalance(targetUser.id);

        const row = new ActionRowBuilder().addComponents(
            new ButtonBuilder()
                .setCustomId(`shop_bal_use:${targetUser.id}`)
                .setLabel('use shop balance')
                .setStyle(ButtonStyle.Primary),
            new ButtonBuilder()
                .setCustomId(`shop_bal_save:${targetUser.id}`)
                .setLabel('save balance')
                .setStyle(ButtonStyle.Secondary)
        );

        await interaction.editReply({
            embeds: [buildShopBalanceEmbed(balance, null, targetUser.id)],
            components: [row]
        });
    },

    async handleButton(interaction) {
        const [prefix, targetUserId] = interaction.customId.split(':');
        const resolvedUserId = targetUserId || interaction.user.id;

        if (prefix === 'shop_bal_save') {
            const balance = await getShopBalance(resolvedUserId);
            const currentDesc = interaction.message?.embeds?.[0]?.description || '';
            const itemMatch = currentDesc.match(/` item\(s\) ` : (.+)/);
            const selectedItem = itemMatch ? itemMatch[1].trim() : null;

            try {
                await interaction.user.send({
                    embeds: [buildShopBalanceEmbed(balance, selectedItem, resolvedUserId)]
                });
                return interaction.reply({
                    content: 'Sent the current shop balance to your DMs.',
                    flags: MessageFlags.Ephemeral
                });
            } catch {
                return interaction.reply({
                    content: 'Could not send a DM. Please check that your DMs are open.',
                    flags: MessageFlags.Ephemeral
                });
            }
        }

        if (prefix === 'shop_bal_use') {
            if (!hasStaffRole(interaction)) {
                return interaction.reply({
                    content: 'Only staff can select an item to use the shop balance.',
                    flags: MessageFlags.Ephemeral
                });
            }

            const menu = new StringSelectMenuBuilder()
                .setCustomId(`shop_bal_item_select:${interaction.message.id}:${resolvedUserId}`)
                .setPlaceholder('Choose what to use the shop balance for')
                .addOptions(SHOP_BALANCE_ITEMS);

            const menuRow = new ActionRowBuilder().addComponents(menu);

            return interaction.reply({
                content: 'Select an item to update the shop balance embed:',
                components: [menuRow],
                flags: MessageFlags.Ephemeral
            });
        }
    },

    async handleSelect(interaction) {
        if (!interaction.customId.startsWith('shop_bal_item_select:')) return;

        if (!hasStaffRole(interaction)) {
            return interaction.reply({
                content: 'Only staff can select an item to use the shop balance.',
                flags: MessageFlags.Ephemeral
            });
        }

        const [, targetMessageId, targetUserId] = interaction.customId.split(':');
        const resolvedUserId = targetUserId || interaction.user.id;
        const chosenItem = interaction.values[0];
        const balance = await getShopBalance(resolvedUserId);

        const originalMessage = await interaction.channel?.messages.fetch(targetMessageId).catch(() => null);
        if (!originalMessage) {
            return interaction.reply({
                content: 'Could not find the original `/shop-bal` message to edit.',
                flags: MessageFlags.Ephemeral
            });
        }

        await originalMessage.edit({
            embeds: [buildShopBalanceEmbed(balance, chosenItem, resolvedUserId)],
            components: originalMessage.components
        });

        await interaction.update({
            content: `Updated embed with \` item(s) \` : ${chosenItem}.`,
            components: []
        });
    }
};

// --- /add-balance ---
const addBalanceCommand = {
    data: new SlashCommandBuilder()
        .setName('add-balance')
        .setDescription("Add or deduct from a user's shop balance (Staff only)")
        .addUserOption(option =>
            option.setName('user')
                .setDescription('The user whose shop balance you want to update')
                .setRequired(true)
        )
        .addStringOption(option =>
            option.setName('action')
                .setDescription('Add or deduct balance')
                .setRequired(true)
                .addChoices(
                    { name: 'Add', value: 'add' },
                    { name: 'Deduct', value: 'deduct' }
                )
        )
        .addNumberOption(option =>
            option.setName('amount')
                .setDescription('Amount in PHP (₱)')
                .setRequired(true)
                .setMinValue(0.01)
        ),

    async execute(interaction) {
        if (!hasStaffRole(interaction)) {
            return interaction.reply({
                content: 'You do not have permission to use this command.',
                flags: MessageFlags.Ephemeral
            });
        }

        const targetUser = interaction.options.getUser('user', true);
        const action = interaction.options.getString('action', true);
        const amount = interaction.options.getNumber('amount', true);

        await interaction.deferReply({ flags: MessageFlags.Ephemeral });

        const delta = action === 'add' ? amount : -amount;
        const { previous, current } = await adjustShopBalance(targetUser.id, delta);
        const actualDelta = Math.abs(current - previous);

        await sendLogEmbed(
            interaction.client,
            `\` add-balance \` : ${interaction.user} ${action === 'add' ? 'added' : 'deducted'} ₱${formatPeso(actualDelta)} ${action === 'add' ? 'to' : 'from'} ${targetUser} (balance: ₱${formatPeso(current)})`
        );

        const embed = new EmbedBuilder()
            .setColor(PASTEL_BLUE)
            .setDescription(
                `\` success \` : ${action === 'add' ? 'Added' : 'Deducted'} **₱${formatPeso(actualDelta)}** ${action === 'add' ? 'to' : 'from'} ${targetUser}.\n` +
                `\` balance \` : **₱${formatPeso(current)}**`
            )
            .setFooter({ text: getGMT8Timestamp() });

        await interaction.editReply({ embeds: [embed] });
    }
};

// -------------------------------------------------------------
// 5. CLIENT, REGISTRATION & ROUTER
// -------------------------------------------------------------
const commands = [
    incentivesCommand,
    trackPointsCommand,
    pointsRankCommand,
    statusCommand,
    sayCommand,
    resetPointsCommand,
    editPointsCommand,
    warningCommand,
    shopBalCommand,
    addBalanceCommand
];

const commandMap = new Map(commands.map(cmd => [cmd.data.name, cmd]));

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMembers
    ]
});

client.once(Events.ClientReady, async (readyClient) => {
    console.log(`Logged in as ${readyClient.user.tag}`);

    const rest = new REST({ version: '10' }).setToken(process.env.DISCORD_TOKEN);
    try {
        await rest.put(
            Routes.applicationCommands(readyClient.user.id),
            { body: commands.map(cmd => cmd.data.toJSON()) }
        );
        console.log(`Registered ${commands.length} slash commands globally.`);
    } catch (err) {
        console.error('Failed to register slash commands:', err);
    }
});

// Monthly auto-reset (1st of every month at 00:00 GMT+8)
cron.schedule('0 0 1 * *', async () => {
    try {
        const deletedCount = await resetAllPoints();
        console.log(`Monthly points reset complete (${deletedCount} records cleared).`);
        await sendLogEmbed(client, `\` cron \` : Monthly reseller points reset completed (${deletedCount} records cleared).`);
    } catch (err) {
        console.error('Monthly points reset failed:', err);
    }
}, {
    timezone: 'Asia/Singapore'
});

client.on(Events.InteractionCreate, async (interaction) => {
    try {
        if (interaction.isChatInputCommand()) {
            const command = commandMap.get(interaction.commandName);
            if (!command) return;
            await command.execute(interaction);
            return;
        }

        if (interaction.isModalSubmit()) {
            if (interaction.customId === 'incentives_modal') {
                await incentivesCommand.handleModal(interaction);
            }
            return;
        }

        if (interaction.isButton()) {
            if (interaction.customId.startsWith('shop_bal_')) {
                await shopBalCommand.handleButton(interaction);
            } else if (interaction.customId.startsWith('reset_points_')) {
                await resetPointsCommand.handleButton(interaction);
            }
            return;
        }

        if (interaction.isStringSelectMenu()) {
            if (interaction.customId.startsWith('shop_bal_item_select:')) {
                await shopBalCommand.handleSelect(interaction);
            }
        }
    } catch (err) {
        console.error('Interaction error:', err);
        const payload = {
            content: 'Something went wrong while processing that interaction.',
            flags: MessageFlags.Ephemeral
        };
        if (interaction.deferred || interaction.replied) {
            await interaction.followUp(payload).catch(() => null);
        } else {
            await interaction.reply(payload).catch(() => null);
        }
    }
});

client.login(process.env.DISCORD_TOKEN);
