#![allow(unexpected_cfgs)]

use anchor_lang::prelude::*;

declare_id!("Efd3SP3WNxb7uz3y1Y8LU8bUe7naBfecdCiidrSCGk25");

pub const OP_ADD: u8 = 0;
pub const OP_SUB: u8 = 1;
pub const OP_MUL: u8 = 2;

pub const STATUS_PENDING: u8 = 0;
pub const STATUS_FULFILLED: u8 = 1;

pub const HANDLE_DOMAIN: &[u8] = b"calculator-host:v1";

#[program]
pub mod calculator_host {
    use super::*;

    pub fn initialize_config(
        ctx: Context<InitializeConfig>,
        coprocessor_pubkey: Pubkey,
    ) -> Result<()> {
        let config = &mut ctx.accounts.config;
        config.authority = ctx.accounts.authority.key();
        config.coprocessor_pubkey = coprocessor_pubkey;
        config.bump = ctx.bumps.config;
        config.created_slot = Clock::get()?.slot;

        msg!(
            "CALC_HOST_EVENT:ConfigInitialized authority={} coprocessor={}",
            config.authority,
            config.coprocessor_pubkey
        );
        Ok(())
    }

    pub fn request_add(
        ctx: Context<RequestOp>,
        a: i64,
        b: i64,
        nonce: u64,
        handle: [u8; 32],
    ) -> Result<()> {
        request_op(ctx, OP_ADD, "ADD", a, b, nonce, handle)
    }

    pub fn request_sub(
        ctx: Context<RequestOp>,
        a: i64,
        b: i64,
        nonce: u64,
        handle: [u8; 32],
    ) -> Result<()> {
        request_op(ctx, OP_SUB, "SUB", a, b, nonce, handle)
    }

    pub fn request_mul(
        ctx: Context<RequestOp>,
        a: i64,
        b: i64,
        nonce: u64,
        handle: [u8; 32],
    ) -> Result<()> {
        request_op(ctx, OP_MUL, "MUL", a, b, nonce, handle)
    }

    pub fn submit_result(
        ctx: Context<SubmitResult>,
        handle: [u8; 32],
        result_value: i64,
    ) -> Result<()> {
        let config = &ctx.accounts.config;

        require!(
            ctx.accounts.coprocessor.key() == config.coprocessor_pubkey,
            CalculatorError::UnauthorizedCoprocessor
        );

        let result = &mut ctx.accounts.result;
        require!(result.handle == handle, CalculatorError::HandleMismatch);
        require!(
            result.status == STATUS_PENDING,
            CalculatorError::AlreadyFulfilled
        );

        // Safety: ensure the stored fields still map to the same handle.
        let expected = derive_handle(
            result.op,
            result.a,
            result.b,
            &result.requester,
            result.nonce,
            &crate::id(),
        );
        require!(expected == handle, CalculatorError::HandleMismatch);

        result.result = result_value;
        result.status = STATUS_FULFILLED;
        result.fulfilled_slot = Clock::get()?.slot;

        msg!(
            "CALC_HOST_EVENT:OpFulfilled handle={} result={}",
            bs58::encode(handle).into_string(),
            result_value
        );
        Ok(())
    }
}

fn request_op(
    ctx: Context<RequestOp>,
    op: u8,
    op_name: &'static str,
    a: i64,
    b: i64,
    nonce: u64,
    handle: [u8; 32],
) -> Result<()> {
    let requester = ctx.accounts.requester.key();
    let program_id = crate::id();

    let derived = derive_handle(op, a, b, &requester, nonce, &program_id);
    require!(derived == handle, CalculatorError::HandleMismatch);

    let result = &mut ctx.accounts.result;
    result.handle = handle;
    result.requester = requester;
    result.op = op;
    result.a = a;
    result.b = b;
    result.nonce = nonce;
    result.status = STATUS_PENDING;
    result.result = 0;
    result.requested_slot = Clock::get()?.slot;
    result.fulfilled_slot = 0;
    result.bump = ctx.bumps.result;

    anchor_lang::solana_program::program::set_return_data(&handle);

    msg!(
        "CALC_HOST_EVENT:OpRequested handle={} requester={} op={} a={} b={} nonce={}",
        bs58::encode(handle).into_string(),
        requester,
        op_name,
        a,
        b,
        nonce
    );
    Ok(())
}

fn derive_handle(
    op: u8,
    a: i64,
    b: i64,
    requester: &Pubkey,
    nonce: u64,
    program_id: &Pubkey,
) -> [u8; 32] {
    let a_bytes = a.to_le_bytes();
    let b_bytes = b.to_le_bytes();
    let nonce_bytes = nonce.to_le_bytes();

    anchor_lang::solana_program::hash::hashv(&[
        HANDLE_DOMAIN,
        &[op],
        &a_bytes,
        &b_bytes,
        requester.as_ref(),
        &nonce_bytes,
        program_id.as_ref(),
    ])
    .to_bytes()
}

#[derive(Accounts)]
pub struct InitializeConfig<'info> {
    #[account(
        init,
        payer = authority,
        space = 8 + Config::LEN,
        seeds = [Config::SEED],
        bump
    )]
    pub config: Account<'info, Config>,
    #[account(mut)]
    pub authority: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(a: i64, b: i64, nonce: u64, handle: [u8; 32])]
pub struct RequestOp<'info> {
    #[account(seeds = [Config::SEED], bump = config.bump)]
    pub config: Account<'info, Config>,

    #[account(
        init,
        payer = requester,
        space = 8 + ResultAccount::LEN,
        seeds = [ResultAccount::SEED, handle.as_ref()],
        bump
    )]
    pub result: Account<'info, ResultAccount>,

    #[account(mut)]
    pub requester: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(handle: [u8; 32])]
pub struct SubmitResult<'info> {
    #[account(seeds = [Config::SEED], bump = config.bump)]
    pub config: Account<'info, Config>,

    #[account(
        mut,
        seeds = [ResultAccount::SEED, handle.as_ref()],
        bump = result.bump
    )]
    pub result: Account<'info, ResultAccount>,

    pub coprocessor: Signer<'info>,
}

#[account]
pub struct Config {
    pub authority: Pubkey,
    pub coprocessor_pubkey: Pubkey,
    pub bump: u8,
    pub created_slot: u64,
}

impl Config {
    pub const SEED: &'static [u8] = b"config";
    pub const LEN: usize = 32 + 32 + 1 + 8;
}

#[account]
pub struct ResultAccount {
    pub handle: [u8; 32],
    pub requester: Pubkey,
    pub op: u8,
    pub a: i64,
    pub b: i64,
    pub nonce: u64,
    pub status: u8,
    pub result: i64,
    pub requested_slot: u64,
    pub fulfilled_slot: u64,
    pub bump: u8,
}

impl ResultAccount {
    pub const SEED: &'static [u8] = b"result";
    pub const LEN: usize = 32 + 32 + 1 + 8 + 8 + 8 + 1 + 8 + 8 + 8 + 1;
}

#[error_code]
pub enum CalculatorError {
    #[msg("Handle mismatch (client must derive handle deterministically).")]
    HandleMismatch,
    #[msg("Only the configured coprocessor can fulfill.")]
    UnauthorizedCoprocessor,
    #[msg("Result already fulfilled.")]
    AlreadyFulfilled,
}
