import type { ResourceModule } from '../types';
import { PAY_BILLS, PAYMENT_RESOURCE, paymentDescription, RECEIVE_PAYMENT } from './description';
import { payBills, receivePayment } from './operations';

export const paymentResource: ResourceModule = {
	option: {
		name: 'Payment',
		value: PAYMENT_RESOURCE,
		description: 'Receive a customer payment or pay vendor bills, applied to open documents',
	},
	authentications: ['oAuth2'],
	description: paymentDescription(),
	operations: { [RECEIVE_PAYMENT]: receivePayment, [PAY_BILLS]: payBills },
};
