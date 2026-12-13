#![no_std]
use soroban_sdk::{contract, contractimpl, contracttype, symbol_short, token, Address, Env, Symbol};

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum EscrowStatus {
    Funded,
    Released,
    Refunded,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EscrowRecord {
    pub depositor: Address,
    pub beneficiary: Address,
    pub auditor: Address,
    pub token: Address,
    pub amount: i128,
    pub milestone: Symbol,
    pub status: EscrowStatus,
}

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Escrow(u64),
}

#[contract]
pub struct EscrowContract;

#[contractimpl]
impl EscrowContract {
    /// Crea y fondea un escrow por hito para garantizar el uso correcto de la donacion.
    pub fn create_escrow(
        env: Env,
        escrow_id: u64,
        depositor: Address,
        beneficiary: Address,
        auditor: Address,
        token: Address,
        amount: i128,
        milestone: Symbol,
    ) {
        if amount <= 0 {
            panic!("amount must be positive");
        }
        if env.storage().persistent().has(&DataKey::Escrow(escrow_id)) {
            panic!("escrow already exists");
        }
        depositor.require_auth();

        let token_client = token::Client::new(&env, &token);
        token_client.transfer(&depositor, &env.current_contract_address(), &amount);

        let record = EscrowRecord {
            depositor,
            beneficiary,
            auditor,
            token,
            amount,
            milestone: milestone.clone(),
            status: EscrowStatus::Funded,
        };

        env.storage()
            .persistent()
            .set(&DataKey::Escrow(escrow_id), &record);

        env.events()
            .publish((symbol_short!("esc_new"), escrow_id, milestone), amount);
    }

    /// El auditor aprueba el cumplimiento del hito y libera los fondos al beneficiario.
    pub fn approve_and_release(env: Env, escrow_id: u64) {
        let mut record: EscrowRecord = env
            .storage()
            .persistent()
            .get(&DataKey::Escrow(escrow_id))
            .expect("escrow not found");

        if record.status != EscrowStatus::Funded {
            panic!("escrow not funded");
        }
        record.auditor.require_auth();

        let token_client = token::Client::new(&env, &record.token);
        token_client.transfer(
            &env.current_contract_address(),
            &record.beneficiary,
            &record.amount,
        );

        record.status = EscrowStatus::Released;
        env.storage()
            .persistent()
            .set(&DataKey::Escrow(escrow_id), &record);

        env.events().publish(
            (symbol_short!("esc_rel"), escrow_id, record.beneficiary),
            record.amount,
        );
    }

    /// Si el hito no se cumple, el auditor devuelve los fondos al depositante/tesoreria.
    pub fn refund(env: Env, escrow_id: u64) {
        let mut record: EscrowRecord = env
            .storage()
            .persistent()
            .get(&DataKey::Escrow(escrow_id))
            .expect("escrow not found");

        if record.status != EscrowStatus::Funded {
            panic!("escrow not funded");
        }
        record.auditor.require_auth();

        let token_client = token::Client::new(&env, &record.token);
        token_client.transfer(
            &env.current_contract_address(),
            &record.depositor,
            &record.amount,
        );

        record.status = EscrowStatus::Refunded;
        env.storage()
            .persistent()
            .set(&DataKey::Escrow(escrow_id), &record);

        env.events().publish(
            (symbol_short!("esc_ref"), escrow_id, record.depositor),
            record.amount,
        );
    }

    pub fn get_escrow(env: Env, escrow_id: u64) -> EscrowRecord {
        env.storage()
            .persistent()
            .get(&DataKey::Escrow(escrow_id))
            .expect("escrow not found")
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::{
        testutils::Address as _,
        token::{Client as TokenClient, StellarAssetClient},
        Env,
    };

    #[test]
    fn test_escrow_release_flow() {
        let env = Env::default();
        env.mock_all_auths();

        let depositor = Address::generate(&env);
        let beneficiary = Address::generate(&env);
        let auditor = Address::generate(&env);

        let token_admin = Address::generate(&env);
        let token_id = env.register_stellar_asset_contract_v2(token_admin).address();
        let sac = StellarAssetClient::new(&env, &token_id);
        let token_client = TokenClient::new(&env, &token_id);
        sac.mint(&depositor, &500);

        let contract_id = env.register(EscrowContract, ());
        let client = EscrowContractClient::new(&env, &contract_id);

        client.create_escrow(
            &1,
            &depositor,
            &beneficiary,
            &auditor,
            &token_id,
            &300,
            &symbol_short!("UTILES"),
        );

        assert_eq!(token_client.balance(&depositor), 200);
        assert_eq!(client.get_escrow(&1).status, EscrowStatus::Funded);

        client.approve_and_release(&1);
        assert_eq!(client.get_escrow(&1).status, EscrowStatus::Released);
        assert_eq!(token_client.balance(&beneficiary), 300);
    }

    #[test]
    fn test_escrow_refund_flow() {
        let env = Env::default();
        env.mock_all_auths();

        let depositor = Address::generate(&env);
        let beneficiary = Address::generate(&env);
        let auditor = Address::generate(&env);

        let token_admin = Address::generate(&env);
        let token_id = env.register_stellar_asset_contract_v2(token_admin).address();
        let sac = StellarAssetClient::new(&env, &token_id);
        let token_client = TokenClient::new(&env, &token_id);
        sac.mint(&depositor, &500);

        let contract_id = env.register(EscrowContract, ());
        let client = EscrowContractClient::new(&env, &contract_id);

        client.create_escrow(
            &2,
            &depositor,
            &beneficiary,
            &auditor,
            &token_id,
            &200,
            &symbol_short!("COMEDOR"),
        );

        client.refund(&2);
        assert_eq!(client.get_escrow(&2).status, EscrowStatus::Refunded);
        assert_eq!(token_client.balance(&depositor), 500);
        assert_eq!(token_client.balance(&beneficiary), 0);
    }
}
