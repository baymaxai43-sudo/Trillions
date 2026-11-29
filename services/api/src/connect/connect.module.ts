import { Module } from '@nestjs/common';
import { ConnectCallbackController, ConnectController } from './connect.controller';
import { ConnectionsService } from './connections.service';

@Module({ controllers: [ConnectController, ConnectCallbackController], providers: [ConnectionsService], exports: [ConnectionsService] })
export class ConnectModule {}
