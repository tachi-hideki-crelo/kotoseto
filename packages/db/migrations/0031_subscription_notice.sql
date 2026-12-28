-- What to tell the user about a purchase: payment (the last renewal could not be
-- charged) or contracts (more than one bought on the Web). NULL: nothing.
ALTER TABLE `subscriptions` ADD `notice` text;
