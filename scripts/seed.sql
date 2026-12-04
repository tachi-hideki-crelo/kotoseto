-- Local development only. This seed is never used by production migrations.
INSERT OR IGNORE INTO user(id,name,email,email_verified) VALUES
 ('demo-owner','立 秀樹','owner@example.test',1),
 ('demo-member','佐藤 美咲','member@example.test',1),
 ('demo-outsider','別チームのユーザー','outsider@example.test',1),
 ('demo-newcomer','新しい利用者','newcomer@example.test',1),
 ('demo-leaver','退会テスト用','leaver@example.test',1),
 ('demo-first','はじめての利用者','first@example.test',1),
 ('demo-invitee','招待された利用者','invitee@example.test',1);
INSERT OR IGNORE INTO workspaces(id,name,owner_id) VALUES ('workspace-main','Crelo チーム','demo-owner'),('workspace-private','別チーム','demo-outsider');
INSERT OR IGNORE INTO workspace_members(workspace_id,user_id) VALUES ('workspace-main','demo-owner'),('workspace-main','demo-member'),('workspace-main','demo-leaver'),('workspace-main','demo-invitee'),('workspace-private','demo-outsider');
INSERT OR IGNORE INTO projects(id,workspace_id,name,description,color,created_at) VALUES
 ('project-web','workspace-main','Webサイト制作','らしさが伝わる、新しいWebサイトをチームでつくる。','#62866b','2026-09-01T00:00:00.000Z'),
 ('project-brand','workspace-main','ブランドデザイン','伝えたい価値を、ことばとデザインに。','#c27b61','2026-09-02T00:00:00.000Z'),
 ('project-team','workspace-main','チーム運営','心地よく働くための、小さな改善を積み重ねる。','#6686b0','2026-09-03T00:00:00.000Z'),
 ('project-private','workspace-private','非公開プロジェクト','アクセス制御の確認用。','#a180ad','2026-09-04T00:00:00.000Z'),
 ('project-invitee','workspace-main','招待テスト','はじめての説明の確認用。','#c9a227','2026-09-05T00:00:00.000Z');
INSERT OR IGNORE INTO project_members(project_id,user_id,role) VALUES
 ('project-web','demo-owner','admin'),('project-web','demo-member','member'),
 ('project-brand','demo-owner','admin'),('project-brand','demo-member','member'),
 ('project-team','demo-owner','admin'),('project-team','demo-member','member'),
 ('project-private','demo-outsider','admin'),
 ('project-invitee','demo-invitee','admin');
INSERT OR IGNORE INTO tasks(id,project_id,title,description,status,priority,assignee_id,due_date,remind_at,created_at,updated_at) VALUES
 ('task-wireframe','project-web','トップページのワイヤーフレーム','ファーストビューと導線を整理。次回のミーティングで共有する。','in_progress','high','demo-owner',date('now','+9 hours'),strftime('%Y-%m-%dT00:00:00.000Z','now','+9 hours'),strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 ('task-logo','project-brand','ロゴデザインの初稿を作成','3つの方向性を検討。シンプルさと親しみやすさを大切に。','in_progress','high','demo-member',date('now','+9 hours','+2 days'),NULL,strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 ('task-photo','project-web','撮影素材の整理・選定','共有された写真から、使用する素材を選びましょう。','todo','medium','demo-member',date('now','+9 hours','+3 days'),NULL,strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 ('task-copy','project-brand','ブランドメッセージをまとめる','お客さまへのヒアリングをもとに、伝えたいことをことばに。','todo','medium','demo-owner',date('now','+9 hours','+4 days'),NULL,strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 ('task-weekly','project-team','週次ミーティングの準備','今週の進捗と、来週に向けた相談事項をまとめる。','todo','low','demo-owner',date('now','+9 hours'),NULL,strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 ('task-design','project-web','デザインの方向性を決定','参考サイトをもとに、配色・書体・余白の方向性を合意。','done','medium','demo-owner',date('now','+9 hours','-1 day'),NULL,strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 ('task-kit','project-brand','参考資料をリサーチ','デザインの参考になる資料を集めました。','done','low','demo-member',date('now','+9 hours','-2 days'),NULL,strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 ('task-notes','project-team','チームの共有ルールを整理','ファイルの命名や連絡方法を確認する。','todo','none',NULL,NULL,NULL,strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 ('task-secret','project-private','別チームの機密タスク','参加者以外に見えてはいけません。','todo','high','demo-outsider',NULL,NULL,strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now'));
INSERT OR IGNORE INTO messages(id,project_id,author_id,body,mentions,created_at,updated_at) VALUES
 ('message-welcome','project-web','demo-owner','新しいサイトの制作をここで進めていきましょう。相談やアイデアも気軽にどうぞ！','[]',strftime('%Y-%m-%dT%H:%M:%fZ','now','-2 hours'),strftime('%Y-%m-%dT%H:%M:%fZ','now','-2 hours')),
 ('message-proposal','project-web','demo-member','お問い合わせページの導線を見直しませんか？スマホからでも迷わず相談できる形にしたいです。','[]',strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 hour'),strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 hour'));
