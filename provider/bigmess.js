'use strict';
const { utils } = require('surgio');

module.exports = {
  // url: 'https://rss0814-main.rss-node.com/link/1axJAyPFMNbFhW40?mu=1&clash=1',
  url: 'https://api0.bigmelook.com/BigME/Subscription/api/v1/client/subscribe?token=683fdda7836e52a077877cbe595e37b9',
  type: 'clash',
  // 定义所有的节点都支持 udpRelay
  udpRelay: true,
  // 添加国旗 emoji
  addFlag: true,
  // nodeFilter: utils.discardKeywords(['地址','流量','时间','Free','官网','回国','用户','设定','限速', '游戏','低速']),
  // nodeFilter: utils.discardKeywords(['地址','官网','回国','用户','设定','限速', '游戏','低速']),
  tfo: true,
  // startPort: 61100,
  renameNode: name => {
    return name + ' | bigmess';
  },
  headers: {
      'User-Agent': 'clash-verge'
    },
  rejectUnauthorized: false,
  requestConfig: {
    headers: {
      // 伪装成 Clash Verge 行为
      'User-Agent': 'clash-verge',
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8',
    }
  }
};
