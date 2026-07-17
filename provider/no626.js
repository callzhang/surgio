'use strict';
const requiredEnv = require('../lib/required-env');
const { utils } = require('surgio');
// Subscription URL is provided via NO626_SUBSCRIPTION_URL.
module.exports = {
    url: requiredEnv('NO626_SUBSCRIPTION_URL'),
    // Subscription URL is provided via NO626_SUBSCRIPTION_URL.
    type: 'clash',
    // 定义所有的节点都支持 udpRelay
    udpRelay: true,
    // 添加国旗 emoji
    addFlag: true,
    nodeFilter: utils.discardKeywords(['官网', '回国', '用户', '设定', '限速', '游戏', '低速']),
    renameNode: name => {
        return name + ' | no626';
    },
};
